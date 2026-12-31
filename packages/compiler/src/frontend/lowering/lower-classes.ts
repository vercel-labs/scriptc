import {
  isJsIteratorGlobal,
  iteratorPrototypeExpr,
  lowerIteratorNew,
} from "./iterator-prototype.js";
import { lowerWrapperNew } from "./primitive-wrappers.js";
import {
  lowerAsyncLocalStorageOptions,
  lowerAsyncResourceConstruction,
  lowerEventEmitterAsyncResourceConstruction,
} from "./builtins/async-context.js";
import { shapeOverlayAnnotated } from "../shape-inference/index.js";
import {
  DATE_TIME_FIELD,
  dateRootOf,
  dateSuperCall,
  isDatePrototypeMethod,
  lowerDateSuperMethodCall,
} from "./builtins/date-classes.js";
import type { FieldTarget } from "./lower-exprs.js";
import { predeclareForwardClass } from "./lower-stmts.js";
import { classInitFlagStore } from "./cycle-initialization.js";
import {
  arrayClassBase,
  arrayClassFieldsFn,
  arrayClassSpeciesFn,
  arraySuperCall,
  refuseArrayClassSpecies,
  lowerArraySuperCall,
} from "./builtins/array-classes.js";
import { lowerDateStaticCall } from "./builtins/dates.js";
import { lowerIntlFormatterNew } from "./builtins/intl-formatters.js";
import { keyedHelperName } from "./stable-names.js";
import { lowerValueReturningConstructorNew } from "./js-dynamic-objects.js";
import { adaptPromiseExecutor } from "./promise-executor-adapter.js";
import { adoptingResolveType, executorResolvesPlainly } from "./promise-resolution.js";
import { dynUndefinedExpr, nodeThrowExpr, strLit, varRef } from "../../ir/build.js";
import { isDynUndefined } from "../../ir/runtime-features.js";
import {
  isPrimitiveValueType,
  staticallyPrimitive,
  throwAfterEach,
  throwTypeError,
} from "./primitive-throws.js";
import {
  constructedFromValue,
  constructedValue,
  constructorForeignFlag,
  constructorPrimitiveFlag,
  superIntoResultSlot,
  rebindingBase,
  publishConstructorResult,
  constructorEntrySlot,
  constructorReturnPlan,
} from "./constructor-returns.js";
import { checkedIterableSpread } from "./checked-iterable-spread.js";
import { checkedIteratorPack } from "./expressions/array-literals.js";
import { lowerReadlineInterfaceNew, lowerReadlineUiNew } from "./builtins/readline.js";
import {
  builtinMemberBindingTarget,
  builtinMemberRequireDecl,
} from "./builtins/module-bindings.js";
import { checkedClassUnionAssertion } from "./class-assertions.js";
import { collectClassMethodMutations } from "./class-method-mutations.js";
import { InternalCompilerError } from "../../errors.js";
/* Class lowering: shape collection over the single-inheritance graph
 * (fields, methods, accessors, overrides), constructor/member lowering with
 * synthesized derived ctors and field initializers, super calls and super
 * accessor access, upcasts, `new` expressions, and the builtin Error
 * hierarchy registration. */
import { fsStreamClassOf, lowerFsStreamNew } from "./builtins/fs-streams.js";
import { codeGenerationCalleeOf, lowerCodeGenerationCall } from "./code-generation.js";
import * as ts from "../ts7/adapter.js";
import { extendsElementOf } from "../heritage-elements.js";
import { staticsEvaluationStatementOf } from "../class-statics-position.js";
import { inertReadOf } from "./inert-reads.js";
import { withoutParentheses } from "../outer-expressions.js";
import { lowerZlibStreamNew, zlibClassName, zlibStreamModeOf } from "./builtins/compression.js";
import {
  classMetadata,
  declarationMetadata,
  wantsDecoratorMetadata,
} from "./decorator-metadata.js";
import { everyStmtList } from "../../ir/traverse.js";
import {
  type BuiltinClassRef,
  builtinClassAliasOf,
  builtinClassRefOf,
} from "./builtins/class-values.js";
import type { FnCtx, Lowerer } from "./lowerer.js";
import {
  cjsTableMemberSymbolOf,
  inlineNamespaceRequireOf,
  lowerWithInlineRequireInit,
} from "./cjs-inline-require.js";
import {
  BIGINT_BYTES_NAMES,
  BOOL,
  BYTES_U8,
  canDynCheckTo,
  DATE_T,
  DYN,
  F64,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrLibFn,
  type IrLocal,
  type IrParam,
  type IrStmt,
  type IrType,
  RUNTIME_EMITTER_CLASS,
  RUNTIME_ERROR_CLASSES,
  RUNTIME_STREAM_CLASSES,
  STRING,
  type SrcLoc,
  classValueConstructor,
  UNDEFINED_T,
  VOID,
  arrayOf,
  isSupportedMapKey,
  isSupportedMapValue,
  isSupportedSetElem,
  isUnitType,
  typeEquals,
  sortArms,
} from "../../ir/ir.js";
import {
  genericCallInstance,
  staticReceiverInstance,
  implicitAnyParamSymbolsOf,
  implicitCallInstance,
  implicitMonoFile,
  genericLocalClassResult,
  type GenericFnInfo,
} from "./generic-functions.js";
import {
  extendInstantiationPath,
  MAX_INSTANTIATION_RECURSION,
  type InstantiationPath,
} from "./instantiation-path.js";
import { appendImplicitUndefinedReturn, hasExplicitJsDocReturn } from "./function-returns.js";
import { bodyReadsArguments } from "../arguments-usage.js";
import { webStreamClassKindOf, webStreamClassValue } from "./builtins/web-streams-dyn.js";
import { errorNameAfterField, errorViewFields } from "./error-name-order.js";
import {
  checkedJsDocumentedParameter,
  documentedParameter,
  generatorMeta,
  generatorParamsBindAtCall,
  isThisParameter,
  type ParamShape,
} from "./call-signatures.js";
import {
  completeCallArgs,
  dynArgumentPack,
  omittedArgFor,
  withTrailingEffects,
} from "./call-arguments.js";
import {
  checkerTypeDescription,
  isGenericCallableMemberType,
  jsOpenObjectType,
  noteScopeSensitiveMapping,
  typeKey,
  withUnitArm,
  X509_DER_FIELD,
  X509_PUBLIC_KEY_FIELD,
  holdsPrimitiveConstructors,
} from "../type-mapper.js";
import {
  canonicalBuiltinModule,
  cjsClassExprWholeExportOf,
  isCjsJsFile,
  isJsSourceFile,
  isModuleExportsAccess,
  locOf,
  requireSpecOf,
} from "../program.js";
import { PoisonError, dynFallbackType, jsFuncNameOf, newFnCtx, own } from "./lowerer.js";
import { islandValueOrigin } from "../node-api-import.js";
import { nativeSubclassOfIslandDiag } from "../../diagnostics/diagnostic.js";
import { isForeignType, isIslandSubclassDecl } from "../../node-islands/boundary.js";
import { declarationGroupKey } from "./type-failure.js";
import {
  narrowOverrideArgument,
  overrideParameterNarrows,
} from "./override-parameter-narrowing.js";
import {
  checkRefusedMemberUse,
  checkRefusedStaticUse,
  memberRefusalMark,
  takeMemberRefusal,
  type RefusedClassMember,
} from "./class-member-refusals.js";
import { noteFunctionSourceNode } from "./function-source-text.js";
import { isAssertClassNew } from "./assert-instances.js";
import { isCjsRequireGlobal } from "./lower-node-module.js";
import { lowerArrayConstructor } from "./containers/array-construction.js";
import { initializedCollectionType } from "./js-collection-types.js";
import {
  jsSourcePatchesCollectionPrototype,
  jsSourcePatchesSetPrototype,
  lowerMapSeedNew,
  lowerSetSeedNew,
  mapFromSeedValue,
} from "./containers/collection-methods.js";
import { lowerObjectConstructor } from "./containers/indexed-objects.js";
import { knownBufEncoding, lowerBufferConstruct } from "./containers/bytes.js";
import { lowerSearchParamsNew } from "./builtins/url.js";
import { lowerTextCodecNew } from "./builtins/text-codecs.js";
import { lowerUrlPatternNew } from "./builtins/urlpattern.js";
import { lowerWebSocketNew } from "./builtins/websocket.js";
import {
  lowerBroadcastChannelNew,
  lowerMessageChannelNew,
  lowerMessagePortNew,
  lowerWorkerNew,
} from "./builtins/workers.js";
import {
  unsupportedPackageValueDiag,
  unsupportedDiag,
  type ScrDiagnostic,
} from "../../diagnostics/diagnostic.js";
import {
  STREAM_API_MEMBERS,
  STREAM_PROP_MEMBERS,
  STREAM_COMPLETION_CALLBACK_INDEX,
  UNDERSCORE_METHODS,
  streamExtraCallbacks,
  lowerStreamNew,
  lowerStreamSuperCall,
  streamCtorShape,
} from "./lower-stream.js";
import {
  builtinEventTargetBaseOf,
  eventTargetApiMembers,
  eventTargetApiMethod,
  eventTargetRootOf,
  eventTargetSuperCall,
  lowerEventTargetMethodCall,
} from "./lower-event-target.js";
import {
  emitOverrideShapeReason,
  emitSpecSuperForward,
  emitterRooted,
  lowerEmitterSuperCall,
  type EmitOverrideRec,
} from "./lower-event-emitter.js";
import { declSymbolOf } from "./lower-modules.js";
import {
  INSPECT_CUSTOM_MEMBER,
  classSymbolKeyOf,
  classSymbolKeyOfSymbol,
  isInspectCustomAccess,
  symbolFieldDisplayName,
  type ClassSymbolIdentity,
} from "./symbol-fields.js";
import {
  lowerHttpAgentNew,
  lowerHttpServerNew,
  lowerNetSocketNew,
  lowerTlsServerNew,
  lowerTlsSocketNew,
} from "./lower-server.js";
import {
  ambientNsRootOf,
  ambientTypesOnlyGlobalSymbolOf,
  ambientUndefReadType,
  ambientUndefVarRootOf,
  ambientUndefinedFnSymbolOf,
  contextualUndefReadType,
  fenceEarlyAliasUse,
  fenceEarlyNsMemberRef,
  nsMemberIdentOf,
  nsUndefRead,
  isNodeUndefinedGlobalRoot,
} from "./lower-namespaces.js";
import { missingLinkRead } from "./missing-link-read.js";
import { refusingFunctionNameOf } from "./builtin-function-fences.js";
import { isGlobalMember } from "./global-values.js";
import { isConstructibleGlobalClass } from "./node-value-reads.js";
import { hostGlobalNameOfRead } from "./host-globals.js";
import { mixinResultBindingClassOf, type MixinInstanceInfo } from "./lower-mixins.js";
import {
  hasLexicalPrivateReference,
  hasStaticThis,
  rejectStaticThis,
  usesStaticReceiver,
} from "./static-this.js";
import { lowerUrlNew } from "./lower-url.js";
import { lowerDgramSocketNew, lowerDnsResolverNew } from "./lower-dgram.js";
import { isNativeProxyInitializer, lowerNativeProxy } from "./expressions/native-proxy.js";
import { classStaticDataFor } from "./class-static-data.js";
import {
  accessorInterceptsBase,
  accessorNames,
  construction,
  constructionPrefix,
} from "./js-class-fields.js";
import { lowerObjectFactoryNew, objectReturningConstructorRefusal } from "./object-factory-new.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import { lowerInstanceConstructorNew } from "./class-instance-constructor.js";
import {
  classPrototypeData,
  prototypeViewable,
  reflectClassPrototype,
} from "./class-prototypes.js";
import { constructionEscape } from "./construction-escapes.js";
import { type ConstructionReads, constructionReads } from "./construction-reads.js";
import {
  checkedClassConstruction,
  checkedClassConstructionPacked,
  primitiveCheckedConstruction,
} from "./class-construction.js";
import {
  initializeRuntimeStatics,
  hasRuntimeStatics,
  classValueStaticReadsLiveTable,
  runtimeStaticDefines,
} from "./class-runtime-statics.js";
import {
  reflectedClassMethodValue,
  reflectedClassStaticMethodValue,
} from "./class-method-values.js";
import { identifierReadSymbol } from "./surfaces.js";
import { classStaticsSubtreeReadable } from "./class-static-tables.js";
import {
  staticFieldReadValue,
  staticOwnOwners,
  staticOwnUpdatesBelow,
} from "./static-own-properties.js";

export function returnsOnlyThis(member: ts.MethodDeclaration): boolean {
  const body = member.body;
  const last = body?.statements?.nodes.at(-1);
  if (!body || !last || !ts.isReturnStatement(last)) return false;
  let valid = true;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      let value = node.expression;
      while (value && ts.isParenthesizedExpression(value)) value = value.expression;
      if (!value || value.kind !== ts.SyntaxKind.ThisKeyword) valid = false;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return valid;
}

/** returnsOnlyThis, also accepting a comma expression whose last operand
 * is `this` (the minifier's `return a(), this.x = v, this`, jose's fluent
 * claim setters). Used only to narrow a call's result back to the
 * receiver's class. */
export function returnsOnlyThisValue(member: ts.MethodDeclaration): boolean {
  const body = member.body;
  const last = body?.statements?.nodes.at(-1);
  if (!body || !last || !ts.isReturnStatement(last)) return false;
  let valid = true;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      let value = node.expression;
      for (;;) {
        while (value && ts.isParenthesizedExpression(value)) value = value.expression;
        if (
          value &&
          ts.isBinaryExpression(value) &&
          value.operatorToken.kind === ts.SyntaxKind.CommaToken
        ) {
          value = value.right;
          continue;
        }
        break;
      }
      if (!value || value.kind !== ts.SyntaxKind.ThisKeyword) valid = false;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return valid;
}

/** True when evaluating this class definition creates a class VALUE more
 * than once, so each evaluation must mint its own constructor object,
 * prototype and statics. A function body runs per call, a loop body per
 * iteration, and an instance field initializer (or constructor parameter
 * default) per construction. A class expression nested in a STATIC member
 * initializer, a computed key or the heritage follows its enclosing
 * class's own evaluation, so the walk continues through those.
 * Top-level definitions evaluated once keep the immortal template. */
export function perEvaluationClass(decl: ts.ClassLikeDeclaration): boolean {
  let child: ts.Node = decl;
  for (
    let parent: ts.Node | undefined = decl.parent;
    parent && !ts.isSourceFile(parent);
    child = parent, parent = parent.parent
  ) {
    if (ts.isFunctionLike(parent) || ts.isClassStaticBlockDeclaration(parent)) return true;
    if (
      ts.isForStatement(parent) ||
      ts.isForInStatement(parent) ||
      ts.isForOfStatement(parent) ||
      ts.isWhileStatement(parent) ||
      ts.isDoStatement(parent)
    )
      return true;
    if ((ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) && perInstanceMember(child))
      return true;
  }
  return false;
}

/** True when `node` — the direct child of the enclosing class on the path
 * to a nested class definition — is evaluated once per INSTANCE: an
 * instance field with an initializer, or a constructor whose parameters
 * have defaults (parameter properties included). */
function perInstanceMember(node: ts.Node): boolean {
  if (ts.isConstructorDeclaration(node))
    return node.parameters.nodes.some((param) => param.initializer !== undefined);
  if (!ts.isPropertyDeclaration(node) || node.initializer === undefined) return false;
  return !ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
}

/** An index signature of the class's instances (`static [key: string]: T`
 * describes the class value instead). */
function isInstanceIndexSignature(member: ts.ClassElement): member is ts.IndexSignatureDeclaration {
  return (
    ts.isIndexSignatureDeclaration(member) &&
    !ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
  );
}

/** Whether the class or a base declares an instance index signature, so a
 * name no class on the chain declares may be an own property of the
 * instance (it lives in the instance's checked-dynamic view). */
export function classHasIndexSignature(info: ClassInfo): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base)
    if (c.decl?.members.nodes.some(isInstanceIndexSignature)) return true;
  return false;
}

/** Whether evaluating `node` can reach the instance under construction or
 * run other code: it mentions `this` or `super`, or calls, constructs or
 * tags anything. A nested function's body does not run when the expression
 * is evaluated (calling it is a call, which answers true). */
function evaluationReachesInstance(node: ts.Node): boolean {
  if (ts.isFunctionLike(node)) return false;
  if (
    node.kind === ts.SyntaxKind.ThisKeyword ||
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isCallExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isTaggedTemplateExpression(node)
  )
    return true;
  let reaches = false;
  ts.forEachChild(node, (child) => {
    if (!reaches && evaluationReachesInstance(child)) reaches = true;
  });
  return reaches;
}

/** The first instance field initializer of `decl` whose evaluation can
 * reach the instance (evaluationReachesInstance), or null. */
function initializerReachingInstance(decl: ts.ClassLikeDeclaration): ts.PropertyDeclaration | null {
  for (const member of decl.members.nodes) {
    if (!ts.isPropertyDeclaration(member) || member.initializer === undefined) continue;
    const modifiers = ts.getModifiers(member);
    if (
      modifiers?.some(
        (m) => m.kind === ts.SyntaxKind.StaticKeyword || m.kind === ts.SyntaxKind.DeclareKeyword,
      )
    )
      continue;
    if (evaluationReachesInstance(member.initializer)) return member;
  }
  return null;
}

/** Whether the constructor body of `decl` can run code of a subclass or
 * hand the instance out, in its body or in a parameter's default value: any
 * call, construction or tagged template besides its own `super(...)` call
 * (whose arguments count), and any use of `this` or `super` other than a
 * member access `this.name` of a name `isAccessor` does not answer for (an
 * accessor is a call a subclass can override; the caller's second question
 * is a field without a slot, which an assignment creates). */
function constructorReachesInstance(
  decl: ts.ClassLikeDeclaration,
  isAccessor: (name: string) => boolean,
): boolean {
  const ctor = decl.members.nodes.find(
    (member): member is ts.ConstructorDeclaration =>
      ts.isConstructorDeclaration(member) && member.body !== undefined,
  );
  if (!ctor?.body) return false;
  const visit = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword)
      return node.arguments.nodes.some(visit);
    if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      node.kind === ts.SyntaxKind.SuperKeyword
    )
      return true;
    if (
      ts.isPropertyAccessExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ThisKeyword &&
      !node.questionDotToken
    )
      return isAccessor(node.name.text);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
    let reaches = false;
    ts.forEachChild(node, (child) => {
      if (!reaches && visit(child)) reaches = true;
    });
    return reaches;
  };
  // A default value of a parameter, and a default or a computed name inside
  // a destructured one, is evaluated when the constructor is entered: it
  // reaches the instance the way a statement of the body does.
  const parameterReaches = (parameter: ts.ParameterDeclaration): boolean =>
    (parameter.initializer !== undefined && visit(parameter.initializer)) ||
    (!ts.isIdentifier(parameter.name) && visit(parameter.name));
  return ctor.parameters.nodes.some(parameterReaches) || visit(ctor.body);
}

/** Whether an instance index signature compiles: a `string` or `number`
 * key (a JavaScript property key either way, so both name the instance's
 * checked-dynamic properties), and a value type that is `any`, `unknown`
 * or one the compiler maps. A typed value's read answers undefined for a
 * missing property (Lowerer.classIndexSignatureRead). */
/** Whether the union `unionId` has an arm for `type`, or for every arm of
 * `type` when it is a union itself: a value of `type` converts into the
 * union by its tag. */
function unionHoldsEveryArm(lowerer: Lowerer, unionId: string, type: IrType): boolean {
  const arms = type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
  return arms.length > 0 && arms.every((arm) => lowerer.armTag(unionId, arm) >= 0);
}

/** The Map slots a JavaScript seed array literal cannot prove, or null.
 * A pair literal's positions are typed by the checker, and a spread's
 * entry type is evidence too when it is a two-position tuple. An entry
 * spread typed as an ordinary array — an untyped callback's `[key, value]`
 * result, or a checked-dynamic iterable — says nothing about either
 * position: Node reads whatever index 0 and index 1 hold, so the checker's
 * inferred Map slot types are a guess taken from the other entries and
 * validating against them throws on the values the spread really
 * contributes (`new Map([...dynEntries, ...typedEntries])`). The slots
 * such a spread leaves open are the checked-dynamic ones. */
function jsSpreadSeedSlots(
  lowerer: Lowerer,
  seed: ts.Expression,
  mapped: IrType & { kind: "map" },
): { key: IrType; value: IrType } | null {
  if (!ts.isArrayLiteralExpression(seed)) return null;
  // A slot holds what the map's entries store: a position type the slot
  // (or one of its union arms) already admits needs no widening.
  const admits = (slot: IrType, position: IrType): boolean =>
    typeEquals(slot, position) ||
    (slot.kind === "union" &&
      (lowerer.unions.get(slot.unionId)?.arms.some((arm) => typeEquals(arm, position)) ?? false));
  let key = mapped.key;
  let value = mapped.value;
  let changed = false;
  for (const element of seed.elements.nodes) {
    if (!ts.isSpreadElement(element)) continue;
    const spread = lowerer.typeOf(element.expression);
    const entry =
      lowerer.checker.isArrayType(spread) || lowerer.checker.isTupleType(spread)
        ? lowerer.checker.getTypeArguments(spread as ts.TypeReference)[0]
        : undefined;
    const mappedEntry = entry === undefined ? null : lowerer.mapTypeOf(entry);
    const arms =
      mappedEntry?.kind === "union"
        ? (lowerer.unions.get(mappedEntry.unionId)?.arms ?? [])
        : mappedEntry === null
          ? []
          : [mappedEntry];
    const positions = arms.map((arm) => {
      const shape = arm.kind === "record" ? lowerer.shapes.get(arm.shapeId) : undefined;
      const keyField = shape?.tuple ? shape.fields.find((field) => field.name === "0") : undefined;
      const valueField = shape?.tuple
        ? shape.fields.find((field) => field.name === "1")
        : undefined;
      return keyField !== undefined && valueField !== undefined
        ? { key: keyField.type, value: valueField.type }
        : null;
    });
    // An entry this spread yields is an array Node reads by index (an
    // untyped callback's `[k, v]`, a checked-dynamic iterable): its static
    // type proves neither slot.
    if (positions.length === 0 || positions.some((position) => position === null)) {
      if (key.kind !== "dyn") {
        key = DYN;
        changed = true;
      }
      if (value.kind !== "dyn") {
        value = DYN;
        changed = true;
      }
      continue;
    }
    for (const position of positions as { key: IrType; value: IrType }[]) {
      if (key.kind !== "dyn" && !admits(key, position.key)) {
        key = DYN;
        changed = true;
      }
      if (value.kind !== "dyn" && !admits(value, position.value)) {
        value = DYN;
        changed = true;
      }
    }
  }
  return changed ? { key, value } : null;
}

function indexSignatureLowers(lowerer: Lowerer, member: ts.IndexSignatureDeclaration): boolean {
  if (!isInstanceIndexSignature(member)) return false;
  const parameter = member.parameters.nodes.length === 1 ? member.parameters.nodes[0] : undefined;
  if (!parameter?.type || !member.type) return false;
  const key = lowerer.checker.getTypeFromTypeNode(parameter.type);
  if ((key.flags & (ts.TypeFlags.String | ts.TypeFlags.Number)) === 0) return false;
  const value = lowerer.checker.getTypeFromTypeNode(member.type);
  if ((value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  const mapped = lowerer.mapTypeOf(value);
  return mapped !== null && mapped.kind !== "void";
}

/** `Symbol.hasInstance` over the standard global. */
export function isSymbolHasInstanceKey(lowerer: Lowerer, key: ts.Expression): boolean {
  let e = key;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return (
    ts.isPropertyAccessExpression(e) &&
    !e.questionDotToken &&
    ts.isIdentifier(e.expression) &&
    lowerer.isStdlibGlobal(e.expression, "Symbol") &&
    ts.isIdentifier(e.name) &&
    e.name.text === "hasInstance"
  );
}

/** The static members keyed by `Symbol.hasInstance`
 * (`static [Symbol.hasInstance](v) { … }`): defining them on the class
 * value's own-property table gives `instanceof` its hook (the runtime
 * consults that table, scr_dyn_has_instance_hook). */
export function staticHasInstanceHookMembers(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
): ts.ClassElement[] {
  return decl.members.nodes.filter((member) => {
    const name = (member as { name?: ts.PropertyName }).name;
    return (
      name !== undefined &&
      ts.isComputedPropertyName(name) &&
      ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword) ===
        true &&
      isSymbolHasInstanceKey(lowerer, name.expression)
    );
  });
}

/** Whether `info` or an ancestor declares a static `Symbol.hasInstance`
 * member. Node's `instanceof` asks the hook on the constructor (inherited
 * through the static prototype chain) and uses OrdinaryHasInstance only
 * when no hook exists. */
export function classDeclaresHasInstanceHook(info: ClassInfo): boolean {
  for (let current: ClassInfo | null = info; current; current = current.base) {
    if (current.hasInstanceHook === true) return true;
  }
  return false;
}

/** Whether `expression` reads an element of a JavaScript array whose
 * compiled storage is checked-dynamic (`const classes = [A, B]`; the
 * array literal of several class constructors lowers as the checked
 * array, and an unannotated file-scope binding keeps that layout). */
function jsCheckedDynamicArrayElement(lowerer: Lowerer, expression: ts.Expression): boolean {
  if (!ts.isElementAccessExpression(expression)) return false;
  if (!isJsSourceFile(ts.getSourceFileOfNode(expression))) return false;
  if (!ts.isIdentifier(expression.expression)) return false;
  const stored =
    lowerer.peekLocal(expression.expression) ?? lowerer.globalOf(expression.expression);
  if (!stored) return false;
  return (
    stored.type.kind === "dyn" || (stored.type.kind === "array" && stored.type.elem.kind === "dyn")
  );
}

/** The class body and member that declare `priv`: the nearest enclosing
 * class declaring the name, static or not, as JavaScript scoping resolves
 * a private name. Null when no enclosing class declares it. */
export function privateNameDeclaration(
  priv: ts.PrivateIdentifier,
): { cls: ts.ClassLikeDeclaration; member: ts.ClassElement } | null {
  for (let node: ts.Node | undefined = priv.parent; node; node = node.parent) {
    if (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) continue;
    const member = node.members.nodes.find((candidate) => {
      const name = (candidate as { name?: ts.PropertyName }).name;
      return name !== undefined && ts.isPrivateIdentifier(name) && name.text === priv.text;
    });
    if (member) return { cls: node, member };
  }
  return null;
}

/** The expression a cast that erases the value's type wraps: `as any`,
 * `as unknown`, and the parenthesized, `!` and `satisfies` forms around
 * one. Such a cast is gone at run time, so a member read under it asks the
 * value the binding holds — the class object — exactly as JavaScript does.
 * Any other assertion names a type the read belongs to and is left alone. */
function erasedCastOperand(lowerer: Lowerer, expression: ts.Expression): ts.Expression {
  for (let e = expression; ;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isSatisfiesExpression(e)
    ) {
      e = e.expression;
      continue;
    }
    if (
      (ts.isAsExpression(e) || ts.isTypeAssertion(e)) &&
      (lowerer.typeOf(e).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
    ) {
      e = e.expression;
      continue;
    }
    return e;
  }
}

export function storedClassValueType(
  lowerer: Lowerer,
  expression: ts.Expression,
  visiting = new Set<ts.Node>(),
): IrType | null {
  if (visiting.has(expression)) return null;
  visiting.add(expression);
  if (ts.isParenthesizedExpression(expression))
    return storedClassValueType(lowerer, expression.expression, visiting);
  if (
    ts.isClassExpression(expression) &&
    !perEvaluationClass(expression) &&
    !lowerer.collectingExprClasses.has(expression)
  ) {
    const info = lowerer.lowerClassExpressionInfo(expression);
    return { kind: "classval", className: info.def.name };
  }
  if (ts.isPropertyAccessExpression(expression) && !expression.questionDotToken) {
    const member = nsMemberIdentOf(lowerer, expression);
    if (member) return storedClassValueType(lowerer, member, visiting);
    // A member of a CommonJS require binding over esbuild's getter table:
    // the checker types it `any`, so the entry's own value binding — the
    // class its getter returns — is the class the access holds. The plain
    // `exports.name = name` spelling types as the class constructor and
    // needs no such step.
    const entry = cjsTableMemberSymbolOf(lowerer, expression);
    const info = entry ? lowerer.classBySymbol.get(entry) : undefined;
    if (info) return { kind: "classval", className: info.def.name };
  }
  if (expression.kind === ts.SyntaxKind.ThisKeyword) {
    const stored = lowerer.resolveThis();
    if (stored?.type.kind === "classval") return stored.type;
  }
  if (ts.isIdentifier(expression)) {
    const stored = lowerer.peekLocal(expression) ?? lowerer.globalOf(expression);
    if (stored?.type.kind === "classval" && lowerer.classes.has(stored.type.className))
      return stored.type;
    const symbol = lowerer.resolveValueSymbol(expression);
    const declaration =
      symbol &&
      symbol.declarations.find(
        (decl) =>
          ts.isVariableDeclaration(decl) &&
          decl.initializer &&
          (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0,
      );
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
      const value = storedClassValueType(lowerer, declaration.initializer, visiting);
      if (value?.kind === "classval") return value;
    }
  }
  // A generic factory's own local class has one class per instance.
  if (ts.isCallExpression(expression)) {
    const local = genericLocalClassResult(lowerer, expression);
    if (local?.kind === "classval") return local;
  }
  const type = lowerer.typeOf(expression);
  const mapped = lowerer.mapTypeOf(type);
  // An element of a CHECKED-DYNAMIC JavaScript array (`const classes =
  // [A, B]`, `both[1]`): the storage holds whichever constructor the array
  // holds, so tsc's inferred element type — best common type spells the
  // first — does not name the class the slot holds at run time.
  if (mapped?.kind === "classval" && jsCheckedDynamicArrayElement(lowerer, expression)) return null;
  if (mapped?.kind === "classval" && !lowerer.classes.has(mapped.className)) {
    for (const signature of lowerer.checker.getConstructSignatures(type)) {
      const constructor = signature.declaration;
      const declaration =
        constructor && ts.isConstructorDeclaration(constructor) ? constructor.parent : undefined;
      if (
        declaration &&
        ts.isClassExpression(declaration) &&
        !perEvaluationClass(declaration) &&
        !lowerer.collectingExprClasses.has(declaration)
      ) {
        const info = lowerer.lowerClassExpressionInfo(declaration);
        return { kind: "classval", className: info.def.name };
      }
    }
  }
  if (mapped?.kind === "classval" || !ts.isCallExpression(expression)) return mapped;
  let callee = expression.expression;
  let calls = 1;
  const aliases = new Set<ts.Node>();
  for (;;) {
    if (aliases.has(callee)) break;
    aliases.add(callee);
    if (ts.isParenthesizedExpression(callee)) {
      callee = callee.expression;
      continue;
    }
    if (ts.isCallExpression(callee)) {
      calls++;
      callee = callee.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const member = nsMemberIdentOf(lowerer, callee);
      if (member) {
        callee = member;
        continue;
      }
    }
    if (ts.isIdentifier(callee)) {
      const symbol = lowerer.resolveValueSymbol(callee);
      const declaration =
        symbol &&
        symbol.declarations.find(
          (decl) =>
            ts.isVariableDeclaration(decl) &&
            decl.initializer &&
            (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0,
        );
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        callee = declaration.initializer;
        continue;
      }
    }
    break;
  }
  if (
    (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) &&
    isJsSourceFile(ts.getSourceFileOfNode(callee)) &&
    !callee.typeParameters?.nodes.length &&
    !lowerer.preparingClassFactories.has(callee)
  ) {
    const signature = lowerer.checker.getSignatureFromDeclaration(callee);
    let result = signature && lowerer.checker.getReturnTypeOfSignature(signature);
    for (let i = 1; result && i < calls; i++) {
      const signatures = lowerer.checker.getCallSignatures(result);
      result =
        signatures.length === 1
          ? lowerer.checker.getReturnTypeOfSignature(signatures[0]!)
          : undefined;
    }
    if (result && lowerer.checker.getConstructSignatures(result).length > 0) {
      const returned = (value: IrExpr): IrType | null => {
        let type = value.type;
        for (let i = 0; i < calls && type.kind === "func"; i++) type = type.ret;
        return type.kind === "classval" ? type : null;
      };
      const home = callee.parent;
      const generic =
        ts.isVariableDeclaration(home) && ts.isIdentifier(home.name)
          ? lowerer.genericFnOf(home.name)
          : null;
      if (generic?.implicitParams && ts.isVariableDeclaration(home) && ts.isIdentifier(home.name)) {
        const factory = lowerer.lowerGenericFnValue(home.name, generic);
        const type = returned(factory);
        if (type) return type;
      }
      lowerer.preparingClassFactories.add(callee);
      const collecting = lowerer.collecting,
        sink = lowerer.diagSink;
      lowerer.collecting = false;
      lowerer.diagSink = null;
      try {
        const factory = lowerer.preparedClassFactories.get(callee) ?? lowerer.lowerLambda(callee);
        lowerer.preparedClassFactories.set(callee, factory);
        const type = returned(factory);
        if (type) return type;
      } finally {
        lowerer.collecting = collecting;
        lowerer.diagSink = sink;
        lowerer.preparingClassFactories.delete(callee);
      }
    }
  }
  // A checked call can erase its returned constructor's ABI while the
  // checker still identifies the class declaration. Collect that class in
  // its factory's lexical scope before choosing the derived native layout.
  // Cache the module-level closure so its captures and lifted bodies are
  // exactly the ones used when the declaration executes.
  for (const signature of lowerer.checker.getConstructSignatures(type)) {
    const declaration = signature.declaration;
    const cls = declaration && ts.isConstructorDeclaration(declaration) ? declaration.parent : null;
    if (!cls || (!ts.isClassExpression(cls) && !ts.isClassDeclaration(cls))) continue;
    let factory: ts.ArrowFunction | ts.FunctionExpression | undefined;
    for (
      let parent: ts.Node | undefined = cls.parent;
      parent && !ts.isSourceFile(parent);
      parent = parent.parent
    ) {
      if (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) factory = parent;
      else if (ts.isFunctionLike(parent)) {
        factory = undefined;
        break;
      }
    }
    if (
      !factory ||
      !isJsSourceFile(ts.getSourceFileOfNode(factory)) ||
      factory.typeParameters?.nodes.length ||
      !ts.isVariableDeclaration(factory.parent) ||
      factory.parent.initializer !== factory ||
      !ts.isVariableDeclarationList(factory.parent.parent) ||
      !(factory.parent.parent.flags & ts.NodeFlags.Const) ||
      !ts.isVariableStatement(factory.parent.parent.parent) ||
      !ts.isSourceFile(factory.parent.parent.parent.parent) ||
      lowerer.preparingClassFactories.has(factory)
    )
      continue;
    if (!lowerer.preparedClassFactories.has(factory)) {
      lowerer.preparingClassFactories.add(factory);
      const collecting = lowerer.collecting,
        sink = lowerer.diagSink;
      lowerer.collecting = false;
      lowerer.diagSink = null;
      try {
        lowerer.preparedClassFactories.set(factory, lowerer.lowerLambda(factory));
      } finally {
        lowerer.collecting = collecting;
        lowerer.diagSink = sink;
        lowerer.preparingClassFactories.delete(factory);
      }
    }
    const resolved = lowerer.mapTypeOf(type);
    if (resolved?.kind === "classval") return resolved;
  }
  return mapped;
}

/** The declaration behind a static method entry: a method, or a static
 * accessor, which collects as the method `get:x` or `set:x` (the instance
 * accessor spelling) and lowers as the same kind of module function. */
export type StaticMethodDeclaration =
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

export interface ClassMethodSignature {
  params: ParamShape[];
  ret: IrType;
  abstract?: true;
  async?: true;
  gen?: NonNullable<IrFunction["generator"]>;
}

export interface ClassInfo {
  def: IrClassDef;
  expressionInitializationEmitted?: true;
  runtimeStatics?: readonly ts.ClassElement[];
  /** Reflection (`Object.assign`, `Object.defineProperty`,
   * `Reflect.deleteProperty`) replaces or deletes the class object's static
   * entries at run time, directly or through an alias of the class: a
   * static read or call must ask the table, never a collected method. */
  reflectiveStatics?: true;
  /** The class declares its own static `Symbol.hasInstance` member:
   * `instanceof` asks the hook before OrdinaryHasInstance. */
  hasInstanceHook?: true;
  /** Direct calls of runtime static methods (directRuntimeStaticCall), by
   * member name. */
  runtimeStaticCalls?: Map<string, GenericFnInfo>;
  runtimePrototypeMembers?: readonly ts.ClassElement[];
  localPrototypeData?: true;
  prototypeMethodValues?: Map<string, IrExpr>;
  prototypeReflectionReady?: true;
  /** The global that records at run time that the prototype view was
   * populated by reflection, so it holds its own `constructor` until the
   * program deletes it (prototypeReflectedFlag). */
  prototypeReflectedFlag?: string;
  prototypeObservedMethodsReady?: true;
  /** The globals holding each observed method's original prototype value
   * (set when the prototype data is built), by method name. A typed call
   * whose slot still holds that value calls the method natively. */
  prototypeOriginals?: Map<string, string>;
  prototypeReflectionRefusal?: string;
  localClass?: {
    context: FnCtx | null;
    bodies: Map<string, IrFunction>;
    captureSources: string[];
    ready: boolean;
    baseExpression?: ts.Expression;
  };
  /** ALL fields visible on instances — the inherited ones included — for
   * receiver-side lookup (def.fields carries the layout order). */
  fields: Map<string, IrType>;
  /** JS fields the collector WIDENED to an undefined-armed union under
   * trust-but-verify: the declaring assignment says `undefined` (the
   * lazy-init `this[k] = void 0`) while the checker types the field from a
   * later write. The slot must hold Node's undefined, so a read the
   * checker narrows back to the bare inferred type keeps the stored union
   * instead of extracting an arm the value may not have. Inherited
   * entries are seeded from the base, like `fields`. */
  runtimeOptionalFields?: ReadonlySet<string>;
  /** `declare` fields of this class: erased at run time (no slot, no own
   * property), so they take no part in the layout or the membership
   * answers, and a read of the name asks the instance's property bag. A
   * subclass answers for an inherited erased name through the base chain,
   * the same way `fields` already carries inherited entries. */
  erasedFields?: ReadonlySet<string>;
  /** OWN fields only (declaration order) with their initializers: the
   * class's constructor runs exactly these — inherited fields initialize in
   * the base constructor, before/via super(). */
  fieldOrder: {
    name: string;
    type: IrType;
    initializer: ts.Expression | undefined;
    /** A bare JS dyn field defines undefined at its declaration position,
     * even if an earlier initializer or base constructor wrote the slot. */
    undefinedInitializer?: SrcLoc;
    /** Redeclared field: initialize the existing slot at this position;
     * no new slot (def.fields excludes it). */
    redeclared?: true;
    /** A JavaScript property first assigned in a method or a conditional
     * constructor position: Node creates the own property only when that
     * assignment runs, so a constructed instance may not have it (the slot
     * reads back undefined either way). */
    deferredCreation?: true;
    errorCause?: true;
  }[];
  /** OWN declared methods only — inherited lookups walk the base chain
   * (findMethodOn). An `abstract` entry is a signature with no body (and
   * no module function): it declares the vtable slot; concrete subclasses
   * fill it (tsc guarantees every instantiable class implements).
   * #PRIVATE members key by their spelled name ('#m', "get:#x") — no
   * public identifier can collide, subclass redeclarations of an
   * inherited private name are fenced at collection, and tsc confines
   * every access site to the declaring class's body, so the base-chain
   * walk IS lexical resolution and privates never join vtables (JS's
   * no-dynamic-dispatch semantics by construction). A `gen` entry has a
   * generator body whose direct calls enter through its spawn wrapper. */
  methods: Map<string, ClassMethodSignature>;
  /** Members a linked module installed on this class's prototype once at
   * its top level (prototype-augmentation.ts): the function expression the
   * method body lowers from. Absent for a class nothing augments. */
  installedMethods?: Map<string, ts.FunctionExpression | ts.MethodDeclaration>;
  /** The descriptor flags an installed member was defined with; omitted
   * fields default to false, as Object.defineProperty's do. */
  installedMethodAttributes?: Map<string, { writable: boolean; configurable: boolean }>;
  /** Own JS overrides whose signature cannot use the inherited ABI. The slot
   * retains that ABI, but its implementation throws before executing. */
  methodEntryFences?: Map<string, ScrDiagnostic>;
  /** Own members whose declaration was refused without rejecting the class
   * (class-member-refusals.ts), keyed like `methods` ("m", "get:x",
   * "set:x"). Each keeps its slot, whose function throws the refusal at
   * entry (methodEntryFences); a statically typed use is a build error. */
  refusedMembers?: Map<string, RefusedClassMember>;
  /** Own static methods left out of `staticMethods` because their
   * signature has no mapping, by name: a use of one reports its refusal
   * (checkRefusedStaticUse). */
  refusedStatics?: Map<string, RefusedClassMember>;
  /** Own TypeScript overrides whose declared result differs from the
   * inherited ABI's but converts into it (`Promise<void>` over `any`, a
   * union narrowed to its inherited arm): the slot function `%C.m` keeps the
   * inherited ABI and converts the result of the body, which lowers as
   * `%C.m$own` with the declared result (async when declared so). */
  returnAdapters?: Map<string, { params: ParamShape[]; ret: IrType; async: boolean }>;
  /** OWN GENERIC instance methods (own type parameters — `m<T>(x: T)`),
   * monomorphized per call site like top-level generic functions: instance
   * `n` is the module function `%C.m%n` taking `this` as param 0. They
   * never enter `methods` (no single ABI signature, no vtable slot), so
   * dispatch is STATIC — calls resolve the nearest declarer on the
   * receiver's static class, and a receiver whose runtime class could
   * override (genericOverrideBelow) must be exact or fences. Inherited
   * lookups walk the base chain (findGenericMethodOn). */
  genericMethods?: Map<string, GenericFnInfo>;
  /** OWN GENERIC static methods — `%C.static:m%n` module functions, the
   * generic twin of staticMethods (same this/super fence, same
   * through-a-VALUE shadowing rules via staticShadowBelow). */
  genericStatics?: Map<string, GenericFnInfo>;
  /** DEFERRED-INIT fields (inherited included, like `fields`): a
   * `stream!: T` definite-assignment assertion (or an SPI-off
   * initializer-less field) whose first assignment happens past the
   * constructor's top level. The SLOT is the undefined-armed union —
   * allocation writes the interned undefined, exactly Node's
   * pre-assignment read — writes wrap into the arm, and every READ is a
   * CHECKED extraction back to the declared type: a genuinely
   * unassigned read throws the catchable TypeError instead of yielding
   * an undefined the declared type cannot hold (SEMANTICS.md). */
  deferredInitFields?: Set<string>;
  /** True when construction may hand the instance to other code (a method
   * call, an argument, a callback, or a base constructor that does) — a
   * subclass's own fields can then be read before their assignment. */
  constructionEscapes?: true;
  /** null for the builtin error classes (runtime-provided; no source).
   * Class EXPRESSIONS carry their ts.ClassExpression here — members,
   * accessors, and locs read identically off either form. */
  decl: ts.ClassLikeDeclaration | null;
  /** Runtime-provided builtin (the Error hierarchy): no bodies lower, `new`
   * and super() calls become error.* libCalls, toString is the runtime's. */
  builtinError?: true;
  /** Runtime-provided node:events EventEmitter: no bodies lower, `new` and
   * super() become emitter.* libCalls, and the whole method surface
   * (on/emit/...) lowers through lower-event-emitter.ts over any class rooted
   * here. Subclass structs embed the ScrEmitter prefix. */
  builtinEmitter?: true;
  /** Runtime-provided node:stream class (Readable/Writable/Duplex/
   * Transform/PassThrough — emitter-rooted): no bodies lower, `new`
   * becomes a stream constructor libCall, the stream method/property
   * surface lowers through lower-stream.ts, and the emitter surface rides
   * the base chain. The value names which SIDES the class carries. User
   * `extends` of these classes is fenced at the declaration (phase 1). */
  builtinStream?: "r" | "w" | "rw";
  /** Runtime-provided EventTarget ("target") or Event ("event") base of
   * compiled subclasses (lower-event-target.ts): no bodies lower, super()
   * becomes an event.* libCall, and the inherited members lower through
   * lower-event-target.ts over any class rooted here. Subclass structs
   * embed the runtime prefix. */
  builtinEventTarget?: "target" | "event";
  /** A class declared `extends Date` (builtins/date-classes.ts): its first
   * field is the hidden `%time` value, super() sets it with the Date
   * constructor's rules, and the Date methods it does not declare lower
   * over that value. Subclasses inherit the field. */
  extendsDate?: true;
  /** A class declared `extends Array` (builtins/array-classes.ts): its
   * instances are arrays of `elem` whose own fields follow the array
   * header, and its TypeScript type maps to `elem[]`. */
  extendsArray?: { elem: IrType };
  /** The synthetic LifetimeRegion class (@scriptc/experimental,
   * lifetime-regions.ts): its constructor is synthesized with the class,
   * and its methods lower at their call sites. */
  lifetimeRegion?: true;
  /** The synthetic InternTable class (@scriptc/experimental,
   * intern-tables.ts): synthesized like lifetimeRegion. */
  internTable?: true;
  /** The synthetic ThreadSlots class (@scriptc/experimental,
   * thread-slots.ts): synthesized like lifetimeRegion. */
  threadSlots?: true;
  /** This class's own `emit` override in the FORWARDING SHAPE (the one
   * EventEmitter member a subclass may re-declare): never in `methods` —
   * emit calls keep routing through the emitter spoke, which lowers the
   * body once per event name as the specialization method `emit:<event>`
   * (lower-event-emitter.ts's emit-overrides block has the whole story). */
  emitOverride?: EmitOverrideRec;
  /** The refusal a class whose base is a standard-library class with no
   * subclass layout keeps for its CONSTRUCTION instead of its definition
   * (fencesConstructionOnly): the constructor body throws it, and defining the
   * class, reading it, comparing it or re-exporting it is ordinary. */
  fencedConstruction?: ScrDiagnostic;
  /** The standard-library base of a fenced construction, as the
   * checked-dynamic class value a JavaScript source reads it as: the class
   * value's static parent and its prototype's parent, exactly as Node links
   * them without constructing. Present exactly when fencedConstruction is. */
  fencedBaseValue?: IrExpr;
  ctor: ts.ConstructorDeclaration | null;
  /** PARAMETER PROPERTIES (`constructor(public x: number)`), in parameter
   * order: each declares a field (placed BEFORE the class's declared
   * fields in the layout — Node's transform hoists the definitions to the
   * top of the class body, verified) and assigns it from the parameter's
   * body local AFTER the field initializers run (Node's order: super() →
   * field initializers → parameter-property assignments → ctor body). */
  paramProps?: { name: string; type: IrType; param: ts.ParameterDeclaration }[];
  /** EFFECTIVE constructor params: the own constructor's, or (constructor
   * omitted) the base's — `new Derived(...)` is typed by tsc against the
   * inherited signature, and the synthesized constructor forwards to it
   * (forwarding the completed ABI values; defaults apply in the base). */
  ctorParams: ParamShape[];
  /** A runtime-provided class whose values construct (`const kinds =
   * [Readable, Writable]`, `(C: typeof EventEmitter) => new C()`): the
   * parameters of its `%C.construct` function (classValueConstructor).
   * Absent for runtime classes that are not values. */
  valueCtorParams?: ParamShape[];
  base: ClassInfo | null;
  /** Family heritage resolves its type arguments separately for each instance. */
  genericBase?: ts.ExpressionWithTypeArguments;
  /** A module class may inherit a compiled ordinary JS constructor. Its
   * callable and prototype are captured when the class declaration runs. */
  callableBase?: {
    expression: ts.Expression;
    constructorId: string;
    prototypeId: string;
    /** `extends Iterator` in JavaScript: the constructor is %Iterator%,
     * the prototype %Iterator.prototype% (scr_js_iterator.c), and super()
     * only evaluates its arguments (the abstract constructor checks
     * NewTarget, which is never %Iterator% for a subclass). */
    iterator?: true;
  };
  factoryBaseExpression?: ts.Expression;
  /** DIRECT subclasses, filled as derived classes collect — the frontend's
   * side of whole-program devirtualization (overrideBelow). */
  subclasses: ClassInfo[];
  /** Property names whose setter this class SYNTHESIZES as a throw: a
   * getter-only override shadows an inherited get/set pair in JS, so a
   * base-typed write reaches this class and throws TypeError (Node's
   * behavior, matched exactly — see collectClassShape). */
  throwingSetters: string[];
  /** STATIC fields with initializers — the honest static subset: each is
   * a module global (`%g.s.<C>.<name>`), assigned once in the declaring
   * file's %init at the class statement's source position (exactly when
   * JS evaluates static initializers, so an initializer reading earlier
   * module bindings sees their values), and read as `C.name` anywhere
   * (lowerStaticFieldRead). Writable (non-readonly) fields are MUTABLE
   * globals; writes lower only through the DECLARING class's own name
   * (`D.x = v` where x is inherited creates an OWN property on D in JS —
   * different storage — and writes through class VALUES would need the
   * same dynamic story: both are named fences). Accessors and
   * initializer-less fields keep the fence. */
  staticFields: {
    name: string;
    type: IrType;
    /** Indexed sources can be absent despite the declared static type. */
    runtimeOptional?: true;
    /** The field's JSDoc annotation does not describe every value the
     * program writes to it (analyzeJsWidenedFields), so a read answers the
     * stored value as it is. */
    widened?: true;
    initializer: ts.Expression;
    globalId: string;
    readonly: boolean;
    /** The declaration the field was collected from: a public key that
     * spells a private name (`static ["#x"]`) is a different member. */
    declaration?: ts.PropertyDeclaration;
  }[];
  /** The names of the static members this class declares in its own body,
   * whether or not they collect below (an accessor whose type has no
   * mapping, a field without an initializer and a member named by a string
   * do not). A declaration is the class's own property in JavaScript, so a
   * lookup of the name stops here (staticDeclarerOf) instead of answering
   * with the member of a base class. Absent on a class that keeps its
   * statics in the constructor's property table (runtimeStatics). */
  declaredStatics?: ReadonlySet<string>;
  /** Shared expando data added after a JS class declaration. */
  staticDataHelper?: string;
  /** STATIC methods — ordinary module functions named `%C.static:m` (the
   * accessor-colon trick: no user identifier can spell it, and statics
   * never join vtables, so IrClassDef doesn't know them). `C.m(args)` is
   * a direct call; `const f = C.m` a zero-capture closure; calls through
   * class VALUES devirtualize when no strict descendant redeclares the
   * member. Receiver-dependent methods specialize for exact receivers;
   * detached methods and `super` retain their fences. Absent on builtins. */
  staticMethods?: Map<
    string,
    {
      params: ParamShape[];
      ret: IrType;
      member: StaticMethodDeclaration;
      receiverInfo?: GenericFnInfo;
    }
  >;
  staticMethodValues?: Map<string, IrExpr>;
  /** Static members lowered over a DYNAMIC receiver for the class value's
   * property table (class-static-tables.ts), by the accessor-colon key. */
  staticTableMethodValues?: Map<string, IrExpr>;
  /** `static { ... }` blocks, in declaration order. They are DECLARATION-TIME
   * CODE, not shape: JS runs each block once when the class statement
   * evaluates, whether or not anything ever references the class — so their
   * statements lower into the declaring file's %init at the class statement's
   * source position, interleaved with the static field initializers in member
   * order (lowerStaticFieldInits). `this` inside a block (the class
   * constructor value — no value form here) fences at collection. Absent on
   * builtin classes and classes without blocks. */
  staticBlocks?: ts.ClassStaticBlockDeclaration[];
  /** SYMBOL-KEYED fields with stable module-level Symbol()/Symbol.for()
   * keys: each identity resolves to an ordinary hidden slot in the static
   * layout. Registry keys share one identity across declarations. The map
   * goes key identity → reserved layout field name; inspect recovers the
   * Symbol(limit) spelling. Inherited entries are seeded from the base.
   * Absent on builtin classes and classes with no symbol-keyed fields. */
  symbolFields?: Map<ClassSymbolIdentity, string>;
  /** Stable symbol keys for computed instance methods. */
  symbolMethods?: Map<ClassSymbolIdentity, string>;
  /** GENERIC class FAMILY (`class Box<T>` itself): the synthetic,
   * never-constructed ancestor every instantiation extends. It owns what
   * JS's one runtime `Box` owns — the statics (one storage location for
   * every instantiation) and the `instanceof Box` interval — and declares
   * no fields, no instance methods, no constructor function. Construction
   * and instance types resolve to instantiations instead (`generic`
   * carries the instance table). */
  generic?: GenericClassInfo;
  /** GENERIC class INSTANTIATION (`Box%0` for `Box<number>`): the family,
   * the type-parameter bindings member lowering runs under (the
   * generic-fn typeParamResolver mechanism), the rendered type arguments
   * for diagnostics, and the demand ordinal (only the FIRST instantiation
   * counts statements toward coverage — re-instantiations re-visit the
   * same source lines). */
  genericInstance?: {
    path: InstantiationPath;
    family: ClassInfo;
    bindings: Map<ts.Symbol, IrType>;
    /** The type arguments as checker types, for the resolutions that need
     * literal identity (a conditional type over a literal argument). */
    tsBindings: Map<ts.Symbol, ts.Type>;
    typeArgsText: string;
    ordinal: number;
  };
  /** MIXIN instantiation (`%mx<start>.<name>` for `M(Base)` at one call
   * site): the call that minted it, the base-parameter type binding its
   * members lower under, the forwarding-constructor flag, and where its
   * static declaration-time code emits (lower-mixins.ts). */
  mixinInstance?: MixinInstanceInfo;
  /** CLASS decorators (`@dec class C`) — standard (TC39 stage-3 / TS 5+)
   * semantics, lowered statically as declaration-time CALLS in %init at
   * the class statement's position: decorator expressions evaluate in
   * source order, applications run in REVERSE order over the class object,
   * and static field initializers/blocks run AFTER the applications (the
   * verified Node order). Present exactly when the declaration carries
   * class-level decorators; `shapes` fills in the post-collection analysis
   * pass (a decorator's return type may name a subclass declared BELOW the
   * class, so analysis cannot run while shapes are still collecting). */
  classDecorators?: ClassDecorationInfo;
  /** LEGACY (`experimentalDecorators`) decorated members, in tsc's emit
   * order — instance members in declaration order, then static properties —
   * lowered at the class statement after the static initializers and blocks
   * (lowerLegacyMemberDecorations). */
  legacyMemberDecorations?: LegacyMemberDecoration[];
  /** LEGACY constructor PARAMETER decorators, in parameter order; their
   * `__param(i, d)` applications run with the class decorations
   * (lowerLegacyClassDecoration). */
  legacyConstructorDecorations?: LegacyParameterDecoration[];
  /** The class's decoration PROVABLY throws before anything else in its
   * definition evaluates (the first effectful item in TC39 evaluation
   * order — class decorators, then heritage, then member decorators and
   * computed keys interleaved — is an AMBIENT decorator name nothing
   * defines; Node erases the declaration, so the read is a
   * ReferenceError). The class registers as an empty SHELL: no members
   * collect (nothing after the throw ever runs — member fences would be
   * fences on dead code), the %init at the class statement is exactly the
   * throw, and every VALUE use (new, the class as a value, extends)
   * fences — the binding never initializes, so compiled code can never
   * legitimately reach one. */
  decorationThrows?: { name: string };
}

/** The decorators of one parameter, as TS's `__param(index, d)` entry
 * orders them. */
export interface LegacyParameterDecoration {
  index: number;
  decorators: ts.Decorator[];
}

/** One legacy (`experimentalDecorators`) decorated member: its decorator
 * expressions, applied at the class statement after the static initializers.
 * A METHOD gets the observed prototype's descriptor (whose original value
 * lives in `ClassInfo.prototypeOriginals`); a PROPERTY gets `undefined` as
 * its descriptor. `name` is the declared string key. */
export interface LegacyMemberDecoration {
  kind: "method" | "property" | "accessor";
  member:
    | ts.MethodDeclaration
    | ts.PropertyDeclaration
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration;
  decorators: ts.Decorator[];
  name: string;
  static: boolean;
  /** Methods: the decorated parameters, in parameter order. */
  parameters: LegacyParameterDecoration[];
}

/** A decorated class's decoration state (see ClassInfo.classDecorators). */
export interface ClassDecorationInfo {
  /** The class-level decorator nodes, source order. */
  nodes: ts.Decorator[];
  /** `experimentalDecorators` semantics: decorator expressions evaluate and
   * apply AFTER the class definition's heritage and static initializers
   * (tsc's legacy emit order), and every decorator is called with the legacy
   * argument list. Absent: TC39 standard semantics. */
  legacy?: true;
  /** Per-decorator analysis (parallel to `nodes`). `call`: the decorator
   * expression's completed function type — the type its VALUE lowers to
   * and the ABI the application call dispatches — and whether it can
   * REPLACE the class (return type is the class or a subclass, per the
   * classval flow rule) rather than returning void/undefined.
   * `ambientThrow`: the decorator names an ambient declaration NOTHING
   * defines (`declare let dec: any`, `declare function dec<T>(t: T): T`)
   * — Node erases it, so evaluating the decorator expression throws the
   * ReferenceError; the program compiles to exactly that crash. */
  shapes?: (
    | { kind: "call"; funcType: Extract<IrType, { kind: "func" }>; replaces: boolean }
    | { kind: "ambientThrow"; name: string }
    /** A legacy decorator whose signature has no concrete nominal call ABI
     * (the standard library's generic `ClassDecorator`, `Function`-typed
     * parameters, union returns): called through the checked-dynamic path
     * with the class value; a result other than the class itself is a
     * runtime refusal. */
    | { kind: "dynamic" }
  )[];
  /** Analysis fenced — diagnostics already reported; emission skips. */
  poisoned?: true;
  /** The MUTABLE classval module global holding the decoration RESULT,
   * present exactly when some decorator can replace the class. TC39 binds
   * the class NAME to the last non-undefined decorator return, so every
   * reference to the name routes through this value: bare reads load it,
   * `new C()` dispatches newValue through it, `C.x` takes the
   * through-a-VALUE static paths, and `instanceof C` reads its interval
   * (instanceOfValue). Absent when every decorator returns void/undefined
   * — the binding provably stays the original class object and every
   * direct path stays direct. */
  valueGlobalId?: string;
}

/** A generic class declaration's monomorphization state, hung off the
 * FAMILY ClassInfo (registered under the class's own qualified name and
 * bound to its symbol — `new`, `instanceof`, statics, and extends all
 * resolve to the family first and reroute to instantiations from there).
 * Instances key by comma-joined type-argument typeKeys; `info` is null
 * WHILE the instance's shape collects (self-referential layouts — `next:
 * Box<T> | null` — re-enter by key and take the name without recursing)
 * and stays null with `poisoned` set when collection fenced. */
export interface GenericClassInfo {
  decl: ts.ClassDeclaration;
  /** Unqualified source name, for diagnostics. */
  baseName: string;
  /** Declaration-order type parameter symbols. */
  typeParams: ts.Symbol[];
  family: ClassInfo;
  instances: Map<string, { name: string; info: ClassInfo | null; poisoned?: boolean }>;
  /** The names the instances took, and the ordinal each name key's next
   * name starts its search at, kept as instances are added. */
  instanceNames?: Set<string>;
  nameOrdinals?: Map<string, number>;
  /** The type parameters a conditional type in the class depends on
   * (literalSensitiveTypeParams), computed on first instantiation. */
  literalSensitive?: Set<ts.Symbol>;
}

/** The KEY symbol behind a LATE-BOUND (`__@name@id`) property: resolved
 * from the argument of the element-access assignment that declared it
 * (`this[kLimit] = v` — the declaration list holds the BinaryExpression
 * or the ElementAccessExpression itself). Null when no declaration has
 * that shape (well-known-symbol members like `[Symbol.iterator]`). */
function lateBoundKeySymOf(lowerer: Lowerer, p: ts.Symbol): ts.Symbol | null {
  for (const d of p.declarations) {
    const access =
      ts.isBinaryExpression(d) && ts.isElementAccessExpression(d.left)
        ? d.left
        : ts.isElementAccessExpression(d)
          ? d
          : null;
    if (!access || !ts.isIdentifier(access.argumentExpression)) continue;
    const sym = lowerer.resolveValueSymbol(access.argumentExpression);
    if (sym) return sym;
  }
  return null;
}

/** Symbol-slot RETURN refinement (5.9.3 ABI parity): tsgo synthesizes no
 * late-bound property for a JS class's `this[k] = v` declaration (the
 * finding-5 family), so an unannotated method whose returns read a
 * declared symbol-keyed slot infers `any` — the checked-dynamic
 * fallback would box a value whose static type the class layout already
 * knows (5.9.3 inferred it through the late-bound property; runtime
 * output was identical either way, but the method ABI carried a dyn
 * box). Recovered here from the layout itself, under a shape that
 * cannot mis-type: an unannotated, non-async, non-generator JS method
 * whose LAST top-level statement is a return (no fall-through
 * `undefined` completion), where EVERY return statement (nested
 * functions excluded — they return elsewhere) returns `this[k]` with a
 * statically-resolved key declared in symbolFields, and all the slots
 * agree on one IR type. Null when the shape doesn't hold — the value
 * stays checked-dynamic exactly as before. */
function symbolSlotReturnType(
  lowerer: Lowerer,
  fnLike: ts.MethodDeclaration,
  symbolFields: ReadonlyMap<ClassSymbolIdentity, string>,
  fields: ReadonlyMap<string, IrType>,
): IrType | null {
  if (symbolFields.size === 0) return null;
  if (fnLike.type !== undefined || !fnLike.body) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(fnLike))) return null;
  if (fnLike.asteriskToken !== undefined) return null;
  if (fnLike.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return null;
  const stmts = fnLike.body.statements.nodes;
  const last = stmts[stmts.length - 1];
  if (!last || !ts.isReturnStatement(last)) return null;
  const returns: ts.ReturnStatement[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n)) returns.push(n);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(fnLike.body, visit);
  let out: IrType | null = null;
  for (const r of returns) {
    let e = r.expression;
    while (e !== undefined && ts.isParenthesizedExpression(e)) e = e.expression;
    if (e === undefined || !ts.isElementAccessExpression(e)) return null;
    if (e.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
    const key = classSymbolKeyOf(lowerer, e.argumentExpression);
    const fieldName = key ? symbolFields.get(key.identity) : undefined;
    const t = fieldName !== undefined ? fields.get(fieldName) : undefined;
    if (t === undefined || t.kind === "dyn") return null;
    if (out !== null && !typeEquals(out, t)) return null;
    out = t;
  }
  return out;
}

/** The error classes whose values construct through error.newOptions. */
const ERROR_CLASS_VALUES: ReadonlySet<string> = new Set([
  "%Error",
  "%TypeError",
  "%RangeError",
  "%SyntaxError",
  "%ReferenceError",
  "%EvalError",
  "%URIError",
]);

/** A builtin error class's value-constructor parameters: the (message?,
 * options?) pair Error takes, or AssertionError's single options record. */
function errorValueCtorParams(irName: string): { valueCtorParams?: ParamShape[] } {
  if (irName === "%AssertionError") return { valueCtorParams: [{ type: DYN, mode: "omittable" }] };
  if (!ERROR_CLASS_VALUES.has(irName)) return {};
  return {
    valueCtorParams: [
      { type: DYN, mode: "omittable" },
      { type: DYN, mode: "omittable" },
    ],
  };
}

/**
 * `RUNTIME_ERROR_PREFIX_FIELDS` mirrors scr_error.h's `ScrError` field for
 * field (after its `rc` and `vt` header), because a subclass's struct puts
 * its own fields right after that prefix: a header field missing here hands
 * its bytes to the subclass's first field. */
export const RUNTIME_ERROR_PREFIX_FIELDS: readonly { name: string; type: IrType }[] = [
  { name: "name", type: STRING },
  { name: "message", type: STRING },
  { name: "%code", type: STRING },
  { name: "%cause", type: DYN },
  { name: "%causeEnumerable", type: BOOL },
  { name: "%messagePresent", type: BOOL },
  { name: "%messageEnumerable", type: BOOL },
  { name: "%namePresent", type: BOOL },
  { name: "%nameEnumerable", type: BOOL },
  { name: "%stackFrames", type: STRING },
  { name: "%stack", type: STRING },
  { name: "%systemErrno", type: F64 },
  { name: "%systemCall", type: STRING },
  { name: "%systemPath", type: STRING },
  { name: "%systemDest", type: STRING },
  { name: "%systemMessage", type: STRING },
  { name: "%systemCode", type: STRING },
  { name: "%nativePlain", type: BOOL },
  { name: "%errnoOrder", type: BOOL },
  // scr_error.h's own `errno` that reads undefined (a DNSException). The
  // layout must mirror the header exactly: a subclass's first field lands
  // on this byte, so a bool field would otherwise set it.
  { name: "%errnoUndefined", type: BOOL },
  { name: "%urlInput", type: STRING },
  { name: "%urlBase", type: STRING },
];

/** The builtin Error hierarchy
 * as eagerly-registered ClassInfos: mapType names them the moment a lib
 * Error type appears, so the infos must exist before any lowering. They
 * are runtime-provided — no decl, no lowerable bodies; `new`/super()/
 * toString reach them through dedicated error.* libCall lowerings, and
 * user classes extend them like any base (the emitted subclass struct
 * embeds ScrError's prefix). */
export function registerBuiltinErrorClasses(lowerer: Lowerer): void {
  const loc = { file: "<builtin>", start: 0, end: 0 };
  for (const [irName, rec] of RUNTIME_ERROR_CLASSES) {
    const base = rec.base ? (lowerer.classes.get(rec.base) ?? null) : null;
    const info: ClassInfo = {
      def: {
        name: irName,
        runtime: true,
        ...(rec.base ? { base: rec.base } : {}),
        // Layout only — `%code` is ScrError's third slot (NULL = absent;
        // fs/exec throw sites stamp it): subclass structs embed it in
        // their prefix, and teardown releases it NULL-guarded like any
        // string field. The '%' name keeps it out of user reach (a
        // subclass declaring its own `code` field lays out AFTER it,
        // never colliding), and it is NOT in the fields map below: the
        // READ has its own `string | undefined` lowering (error.code),
        // never a plain-string field access. `%cause` is the following
        // owned dyn slot; NULL means absent, dyn undefined means present.
        fields: [...RUNTIME_ERROR_PREFIX_FIELDS],
        loc,
      },
      fields: new Map([
        ["name", STRING],
        ["message", STRING],
      ]),
      fieldOrder: [],
      // Only the root declares toString — subclasses (builtin and user)
      // reach it through the base-chain walk, so its declarer is always
      // %Error and calls lower to the one runtime implementation.
      methods:
        rec.base === null
          ? new Map<
              string,
              {
                params: ParamShape[];
                ret: IrType;
                abstract?: true;
                async?: true;
                gen?: NonNullable<IrFunction["generator"]>;
              }
            >([["toString", { params: [], ret: STRING }]])
          : new Map(),
      decl: null,
      builtinError: true,
      ctor: null,
      // Inherited constructors forward both raw arguments. The runtime
      // applies the undefined message default and InstallErrorCause.
      ctorParams: [
        { type: DYN, mode: "omittable" },
        { type: DYN, mode: "omittable" },
      ],
      // The ECMAScript error constructors take (message?, options?);
      // DOMException, AggregateError, AssertionError and SuppressedError
      // have their own construction and are not values.
      ...errorValueCtorParams(irName),
      base,
      subclasses: [],
      throwingSetters: [],
      staticFields: [],
    };
    if (base) {
      base.subclasses.push(info);
      lowerer.subclassLinks++;
    }
    lowerer.classes.set(irName, info);
  }
}

/** The runtime-provided node:events EventEmitter as an eagerly-registered
 * ClassInfo (the error-hierarchy story): mapType names `%EventEmitter`
 * the moment an emitter type appears, so the info must exist before any
 * lowering. No decl, no lowerable bodies — `new`/super() reach it
 * through emitter.* libCalls, the method surface lowers through
 * lower-event-emitter.ts, and user classes extend it like any base (the
 * emitted subclass struct embeds ScrEmitter's registry/name prefix —
 * carried by the BACKEND, not by IR fields, so the fields list stays
 * empty and subclass field layout starts right after the prefix). */
export function registerBuiltinEmitterClass(lowerer: Lowerer): void {
  const loc = { file: "<builtin>", start: 0, end: 0 };
  const info: ClassInfo = {
    def: { name: RUNTIME_EMITTER_CLASS, runtime: true, fields: [], loc },
    fields: new Map(),
    fieldOrder: [],
    methods: new Map(),
    decl: null,
    builtinEmitter: true,
    ctor: null,
    // `new EventEmitter()` — zero-argument (the options bag fences at
    // construction sites; the checker may admit it via @types/node).
    ctorParams: [],
    valueCtorParams: [],
    base: null,
    subclasses: [],
    throwingSetters: [],
    staticFields: [],
  };
  lowerer.classes.set(RUNTIME_EMITTER_CLASS, info);
}

/** `class Bus extends require("events") {}` in a CommonJS module: the
 * events module is the EventEmitter class itself, so the base is the
 * runtime emitter, exactly as through a `require("events")` binding. */
export function builtinRequireBaseOf(lowerer: Lowerer, node: ts.Expression): ClassInfo | null {
  let expr = node;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isCallExpression(expr) || !isJsSourceFile(expr.getSourceFile())) return null;
  const spec = requireSpecOf(expr);
  if (spec === null || canonicalBuiltinModule(spec) !== "events") return null;
  if (!isCjsRequireGlobal(lowerer, expr.expression)) return null;
  return lowerer.classes.get(RUNTIME_EMITTER_CLASS) ?? null;
}

/** The runtime-provided node:stream classes as eagerly-registered
 * ClassInfos (the emitter story): mapType names `%Readable` et al the
 * moment a stream type appears, so the infos must exist before any
 * lowering. Each roots at the emitter through its base chain, so the
 * EventEmitter method surface, upcasts, and instanceof intervals apply
 * unchanged; the stream method/property surface lowers through
 * lower-stream.ts. No decl, no lowerable bodies, empty field lists —
 * every instance is runtime-allocated (user `extends` is fenced). */
export function registerBuiltinStreamClasses(lowerer: Lowerer): void {
  const loc = { file: "<builtin>", start: 0, end: 0 };
  for (const [irName, rec] of RUNTIME_STREAM_CLASSES) {
    const base = lowerer.classes.get(rec.base) ?? null;
    const info: ClassInfo = {
      def: { name: irName, runtime: true, base: rec.base, fields: [], loc },
      fields: new Map(),
      fieldOrder: [],
      methods: new Map(),
      decl: null,
      builtinStream: rec.sides,
      ctor: null,
      // `new Readable(opts?)` — the options bag is parsed structurally
      // by the stream spoke (lowerNew never completes against this).
      ctorParams: [],
      // Construction through a class value builds the stream without
      // options (lowerNew reports options passed through a value).
      valueCtorParams: [],
      base,
      subclasses: [],
      throwingSetters: [],
      staticFields: [],
    };
    if (base) {
      base.subclasses.push(info);
      lowerer.subclassLinks++;
    }
    lowerer.classes.set(irName, info);
  }
}

/** The stream ClassInfo a VALUE symbol refers to (`new Readable(...)`,
 * `x instanceof Writable`) — any import spelling resolves to the
 * ambient class. Provenance: a stdlib-file CLASS declaration inside the
 * "stream" ambient module, EXCLUDING @types/node's (whose stream.Readable
 * also types child stdio — under @types/node the childStream mapping
 * keeps priority and the static stream classes stand down; the shipped
 * fallback declarations are the supported surface). A const binding of
 * one (`const R = Readable`) names the same class (builtinClassAliasOf). */
export function builtinStreamInfoOf(
  lowerer: Lowerer,
  symbol: ts.Symbol | null | undefined,
): ClassInfo | null {
  if (!symbol) return null;
  const alias = builtinClassAliasOf(lowerer, symbol);
  if (alias !== null) return alias.kind === "stream" ? alias.info : null;
  if (!lowerer.isStdlibSymbol(symbol)) {
    // A const ALIAS of a namespace member (`const Writable =
    // stream.Writable` — the two-step spelling; the one-step
    // require('stream').Writable rides the same walk): follow the
    // member to the stdlib class symbol. The declaration itself is
    // alias plumbing (streamClassAliasDecl — both declaration walks
    // skip it).
    // A `var`/`let` binding of the inline require member
    // (`var Transform = require("stream").Transform`) is the same alias
    // plumbing as builtinMemberRequireDecl's: its declaration owns no
    // storage either way.
    const decl = symbol.valueDeclaration;
    if (
      decl &&
      ts.isVariableDeclaration(decl) &&
      ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 ||
        builtinMemberRequireDecl(decl.name, decl.initializer)) &&
      decl.initializer !== undefined &&
      ts.isPropertyAccessExpression(decl.initializer) &&
      !decl.initializer.questionDotToken &&
      lowerer.builtinNamespaceModuleOf(decl.initializer.expression) === "stream"
    ) {
      const mSym = lowerer.checker.getSymbolAtLocation(decl.initializer.name);
      const target =
        mSym && mSym.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(mSym) : mSym;
      if (target && target !== symbol) return builtinStreamInfoOf(lowerer, target);
    }
    return null;
  }
  let irName: string | null = null;
  for (const [name, rec] of RUNTIME_STREAM_CLASSES) {
    if (rec.lib === ts.symbolName(symbol)) irName = name;
  }
  if (!irName) return null;
  // Both the bundled declarations and @types/node declare the classes
  // inside `declare module "stream"` (@types/node nests them in the module's
  // `internal` namespace).
  const declared = symbol.declarations.some((d) => {
    if (!ts.isClassDeclaration(d)) return false;
    let node: ts.Node | undefined = d.parent;
    while (node) {
      if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
        return node.name.text === "stream" || node.name.text === "node:stream";
      }
      node = node.parent;
    }
    return false;
  });
  return declared ? (lowerer.classes.get(irName) ?? null) : null;
}

/** A dictionary lookup may be absent even when its checker type is a
 * required reference. Keep literal nullish fallbacks in inferred JS storage. */
function jsFieldInitializerType(lowerer: Lowerer, type: IrType, expression: ts.Expression): IrType {
  if (ts.isIdentifier(expression)) {
    const symbol = lowerer.checker.getSymbolAtLocation(expression);
    if (
      symbol &&
      symbol.declarations.some(
        (decl) =>
          ts.isParameter(decl) &&
          ((ts.isConstructorDeclaration(decl.parent) &&
            !checkedJsDocumentedParameter(lowerer, decl)) ||
            (lowerer.typeOf(expression).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0),
      )
    )
      return DYN;
  }
  // Shape inference's overlay types a field as a record or array only when
  // the analysis proves its values never reach code that could observe a
  // copy, so those fields keep their native layout.
  if (
    (type.kind === "array" || type.kind === "record") &&
    !shapeOverlayAnnotated(expression.parent?.parent ?? expression)
  )
    return DYN;
  // JavaScript documentation cannot guarantee that a call or an indexed
  // read returns a present number. Numeric fields receiving those values
  // must retain undefined, so later arithmetic performs JS coercion (NaN).
  if (type.kind === "f64" && isJsSourceFile(ts.getSourceFileOfNode(expression))) {
    const assignment = expression.parent;
    const left = ts.isBinaryExpression(assignment) ? assignment.left : null;
    const field =
      left &&
      ts.isPropertyAccessExpression(left) &&
      left.expression.kind === ts.SyntaxKind.ThisKeyword
        ? left.name.text
        : null;
    let owner: ts.Node | undefined = expression.parent;
    while (owner && !ts.isClassDeclaration(owner) && !ts.isClassExpression(owner))
      owner = owner.parent;
    if (field && owner) {
      let acceptsUnchecked = false;
      const scan = (node: ts.Node): void => {
        if (
          acceptsUnchecked ||
          (node !== owner && (ts.isClassDeclaration(node) || ts.isClassExpression(node)))
        )
          return;
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(node.left) &&
          node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          node.left.name.text === field
        ) {
          let rhs = node.right;
          while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
          if (ts.isCallExpression(rhs) || ts.isElementAccessExpression(rhs))
            acceptsUnchecked = true;
        }
        ts.forEachChild(node, scan);
      };
      scan(owner);
      if (acceptsUnchecked) return DYN;
    }
  }
  let node = expression;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isCallExpression(node) && type.kind === "bytes") {
    let prototypeArgument = false;
    for (const argument of node.arguments.nodes)
      ts.walkPreorder(argument, (part) => {
        if (
          !ts.isPropertyAccessExpression(part) ||
          part.expression.kind !== ts.SyntaxKind.ThisKeyword
        )
          return;
        const symbol = lowerer.checker.getSymbolAtLocation(part.name);
        if (
          symbol &&
          symbol.declarations.some((decl) => {
            const member = ts.isBinaryExpression(decl) ? decl.left : decl;
            return (
              ts.isPropertyAccessExpression(member) &&
              ts.isPropertyAccessExpression(member.expression) &&
              member.expression.name.text === "prototype"
            );
          })
        )
          prototypeArgument = true;
        // JS checkers can synthesize a property declaration for prototype
        // assignments. Keep the source ownership proof when that happens.
        let owner: ts.Node | undefined = node.parent;
        while (owner && !(ts.isClassDeclaration(owner) || ts.isClassExpression(owner)))
          owner = owner.parent;
        if (owner && (ts.isClassDeclaration(owner) || ts.isClassExpression(owner)) && owner.name) {
          const className = owner.name.text;
          for (const statement of ts.getSourceFileOfNode(owner).statements.nodes) {
            if (
              !ts.isExpressionStatement(statement) ||
              !ts.isBinaryExpression(statement.expression)
            )
              continue;
            const left = statement.expression.left;
            if (
              statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              ts.isPropertyAccessExpression(left) &&
              left.name.text === part.name.text &&
              ts.isPropertyAccessExpression(left.expression) &&
              left.expression.name.text === "prototype" &&
              ts.isIdentifier(left.expression.expression) &&
              left.expression.expression.text === className
            )
              prototypeArgument = true;
          }
        }
      });
    // A prototype-selected conversion can return different container kinds
    // in subclasses even when JSDoc describes the base class's default.
    if (prototypeArgument) return DYN;
  }
  if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    const ret = lowerer.declaredReturnType(node, node);
    const arms = type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
    // Inferred arithmetic may return a checked Number or BigInt. Preserve
    // the callable when its native return ABI differs from the checker slot.
    if (arms.some((arm) => arm.kind === "func" && !typeEquals(arm.ret, ret))) return DYN;
  }
  if (node.kind === ts.SyntaxKind.NullKeyword)
    return withUnitArm(type, "nullT", lowerer.unions) ?? type;
  const inferred = lowerer.typeOf(node);
  const scalar =
    (inferred.flags & ts.TypeFlags.BooleanLike) !== 0
      ? "bool"
      : (inferred.flags & ts.TypeFlags.NumberLike) !== 0
        ? "f64"
        : (inferred.flags & ts.TypeFlags.StringLike) !== 0
          ? "string"
          : (inferred.flags & ts.TypeFlags.BigIntLike) !== 0
            ? "bigint"
            : (inferred.flags & ts.TypeFlags.ESSymbolLike) !== 0
              ? "symbol"
              : null;
  if (
    scalar &&
    type.kind !== "dyn" &&
    type.kind !== scalar &&
    !(
      type.kind === "union" &&
      lowerer.unions.get(type.unionId)?.arms.some((arm) => arm.kind === scalar)
    )
  )
    return DYN;
  for (const arm of inferred.isUnionType() ? ts.constituentTypes(inferred) : [inferred]) {
    if ((arm.flags & ts.TypeFlags.Undefined) !== 0) type = lowerer.withUndefinedArmOf(type) ?? type;
    if ((arm.flags & ts.TypeFlags.Null) !== 0)
      type = withUnitArm(type, "nullT", lowerer.unions) ?? type;
  }
  if (ts.isConditionalExpression(node)) {
    return jsFieldInitializerType(
      lowerer,
      jsFieldInitializerType(lowerer, type, node.whenTrue),
      node.whenFalse,
    );
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      type = jsFieldInitializerType(lowerer, type, node.left);
    if (
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    )
      return jsFieldInitializerType(lowerer, type, node.right);
  }
  return type;
}

function inheritedJsFieldType(
  lowerer: Lowerer,
  decl: ts.ClassDeclaration | ts.ClassExpression,
  name: string,
  type: IrType,
): IrType {
  for (const expression of lowerer.inheritedJsFieldWrites.get(decl)?.get(name) ?? []) {
    if (expression === null) {
      // A bare redeclaration in a descendant defines `undefined` at that
      // class's field position, so the shared slot must hold undefined.
      const widened = lowerer.withUndefinedArmOf(type) ?? DYN;
      if (!typeEquals(type, widened)) type = widened;
      continue;
    }
    // Keep one shared layout, including sibling subclasses. A descendant
    // initializer that exceeds the base slot needs checked JS storage.
    if (!typeEquals(type, jsFieldInitializerType(lowerer, type, expression))) return DYN;
  }
  return type;
}

function returnsWidenedJsField(
  lowerer: Lowerer,
  decl: ts.ClassDeclaration | ts.ClassExpression,
  member: ts.MethodDeclaration,
  fields: ReadonlyMap<string, IrType>,
  ret: IrType,
  runtimeOptional: ReadonlySet<string>,
): boolean {
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(member)) ||
    member.type ||
    member.asteriskToken ||
    hasExplicitJsDocReturn(member)
  )
    return false;
  const widened = (expression: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(expression)) return widened(expression.expression);
    if (ts.isConditionalExpression(expression))
      return widened(expression.whenTrue) || widened(expression.whenFalse);
    if (ts.isCallExpression(expression)) {
      const callee = expression.expression;
      const symbol = ts.isPropertyAccessExpression(callee)
        ? lowerer.checker.getSymbolAtLocation(callee.name)
        : ts.isElementAccessExpression(callee)
          ? lowerer.checker.getPropertyOfType(
              lowerer.typeOf(callee.expression),
              lowerer.foldedStringKeyOf(callee.argumentExpression) ?? "",
            )
          : undefined;
      if (
        symbol &&
        symbol.declarations.some(
          (declaration) =>
            ts.isMethodDeclaration(declaration) && lowerer.checkedVirtualJsMethods.has(declaration),
        )
      )
        return true;
    }
    const name = ts.isPropertyAccessExpression(expression)
      ? expression.name.text
      : ts.isElementAccessExpression(expression)
        ? lowerer.foldedStringKeyOf(expression.argumentExpression)
        : null;
    if (ts.isPropertyAccessExpression(expression)) {
      const symbol = lowerer.checker.getSymbolAtLocation(expression.name);
      if (
        symbol &&
        symbol.declarations.some(
          (declaration) =>
            (ts.isGetAccessorDeclaration(declaration) ||
              ts.isSetAccessorDeclaration(declaration)) &&
            lowerer.checkedVirtualJsAccessors.has(declaration),
        )
      )
        return true;
    }
    if (
      name !== null &&
      (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) &&
      expression.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      return (
        fields.get(name)?.kind === "dyn" ||
        inheritedJsFieldType(lowerer, decl, name, ret).kind === "dyn" ||
        // Trust-but-verify: the field's SLOT holds the undefined arm (a
        // `this.x = void 0` lazy reset) while the checker inferred the
        // return from a later write. The method answers whatever the slot
        // holds, so the result crosses as a checked value instead of the
        // stem the annotation names.
        runtimeOptional.has(name)
      );
    }
    return false;
  };
  let result = false;
  const scan = (node: ts.Node): void => {
    if (result || ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression && widened(node.expression)) result = true;
    ts.forEachChild(node, scan);
  };
  if (member.body) scan(member.body);
  return result;
}

/** The undefined-armed union of a JS class property's inferred type — the
 * honest slot for a field first assigned outside the constructor's top
 * level (undefined until the write runs, Node-exact). Null when the
 * inference is unmappable or an arm-less kind that cannot join a union
 * (genResultRecord's list, including scalar-backed Date values). */
function undefArmedFieldType(lowerer: Lowerer, p: ts.Symbol): IrType | null {
  const t = lowerer.checker.getTypeOfSymbol(p);
  const site = p.declarations[0];
  let mapped = lowerer.mapTypeOf(t) ?? (site ? dynFallbackType(lowerer, site, t) : null);
  if (mapped && site) mapped = jsOpenObjectType(site, mapped, lowerer.shapes, lowerer.unions);
  if (!mapped || mapped.kind === "void") return null;
  for (const declaration of p.declarations) {
    const assignment = ts.isBinaryExpression(declaration) ? declaration : declaration.parent;
    if (
      assignment &&
      ts.isBinaryExpression(assignment) &&
      assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      mapped = jsFieldInitializerType(lowerer, mapped, assignment.right);
    }
  }
  // An implicit JS value already carries undefined in its native box.
  if (mapped.kind === "dyn") return mapped;
  const byKey = new Map<string, IrType>();
  const arms =
    mapped.kind === "union" ? (lowerer.unions.get(mapped.unionId)?.arms ?? []) : [mapped];
  for (const a of arms) {
    if (a.kind === "regex" || a.kind === "generator") {
      return null;
    }
    byKey.set(typeKey(a), a);
  }
  byKey.set(typeKey(UNDEFINED_T), UNDEFINED_T);
  const sorted = sortArms([...byKey.values()]);
  return { kind: "union", unionId: lowerer.unions.intern(sorted) };
}

/** The emitter ClassInfo a VALUE symbol refers to (`new EventEmitter`,
 * `extends EventEmitter`, `x instanceof EventEmitter`) — any import
 * spelling (named/default/namespace member, CJS require) resolves to
 * the ambient class. Provenance-checked like the error classes: only a
 * stdlib-file declaration inside the "events" ambient module counts. A
 * const binding of it (`const E = EventEmitter`) names the same class
 * (builtinClassAliasOf). */
export function builtinEmitterInfoOf(
  lowerer: Lowerer,
  symbol: ts.Symbol | null | undefined,
): ClassInfo | null {
  if (!symbol) return null;
  const alias = builtinClassAliasOf(lowerer, symbol);
  if (alias !== null) return alias.kind === "emitter" ? alias.info : null;
  if (!lowerer.isStdlibSymbol(symbol)) {
    // A const ALIAS of the emitter class member (`const EventEmitter =
    // require('node:events').EventEmitter` — commander's spelling; the
    // two-step `const EE = events.EventEmitter` rides the same walk):
    // follow the member off the module namespace. The declaration
    // itself is alias plumbing (builtinMemberRequireDecl — both
    // declaration walks skip it).
    const decl = symbol.valueDeclaration;
    if (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 ||
        builtinMemberRequireDecl(decl.name, decl.initializer)) &&
      decl.initializer !== undefined &&
      ts.isPropertyAccessExpression(decl.initializer) &&
      !decl.initializer.questionDotToken &&
      decl.initializer.name.text === "EventEmitter" &&
      lowerer.builtinNamespaceModuleOf(decl.initializer.expression) === "events"
    ) {
      return lowerer.classes.get(RUNTIME_EMITTER_CLASS) ?? null;
    }
    return null;
  }
  if (ts.symbolName(symbol) !== "EventEmitter") return null;
  const declared = symbol.declarations.some(
    (d) => (ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d)) && declaredInEventsModule(d),
  );
  return declared ? (lowerer.classes.get(RUNTIME_EMITTER_CLASS) ?? null) : null;
}

function declaredInEventsModule(declaration: ts.Declaration): boolean {
  let node: ts.Node | undefined = declaration.parent;
  while (node) {
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      return node.name.text === "events" || node.name.text === "node:events";
    }
    node = node.parent;
  }
  return false;
}

export function isEventEmitterAsyncResourceSymbol(
  lowerer: Lowerer,
  symbol: ts.Symbol | null | undefined,
): boolean {
  if (!symbol || !lowerer.isStdlibSymbol(symbol)) return false;
  if (ts.symbolName(symbol) !== "EventEmitterAsyncResource") return false;
  return symbol.declarations.some((d) => ts.isClassDeclaration(d) && declaredInEventsModule(d));
}

/** The builtin error ClassInfo a VALUE symbol refers to (`new Error`,
 * `extends TypeError`, `x instanceof RangeError`), or null. Provenance-
 * checked: only the standard library's declarations count — a user's own
 * `class Error` resolves through classBySymbol instead. A const binding
 * of one (`const E = TypeError`) names the same class
 * (builtinClassAliasOf). */
export function builtinErrorInfoOf(
  lowerer: Lowerer,
  symbol: ts.Symbol | null | undefined,
): ClassInfo | null {
  if (!symbol) return null;
  const alias = builtinClassAliasOf(lowerer, symbol);
  if (alias !== null) return alias.kind === "error" ? alias.info : null;
  if (!lowerer.isStdlibSymbol(symbol)) return null;
  for (const [irName, rec] of RUNTIME_ERROR_CLASSES) {
    if (rec.lib === ts.symbolName(symbol)) return lowerer.classes.get(irName) ?? null;
  }
  return null;
}

/** The instance-method surface the runtime EventEmitter owns — subclass
 * members with these names are fenced (collectClassShapeInner) and calls
 * to them on emitter-rooted receivers lower through lower-event-emitter.ts. */
export const EMITTER_API_MEMBERS: ReadonlySet<string> = new Set([
  "on",
  "addListener",
  "once",
  "prependListener",
  "prependOnceListener",
  "off",
  "removeListener",
  "removeAllListeners",
  "emit",
  "listenerCount",
  "listeners",
  "rawListeners",
  "eventNames",
  "setMaxListeners",
  "getMaxListeners",
]);

/** The decorators of a class-like or member node (they live in
 * `modifiers` since TS 4.8). */
export function decoratorNodesOf(n: ts.Node): ts.Decorator[] {
  return (
    ((n as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []) as ts.Node[]
  ).filter((m): m is ts.Decorator => m.kind === ts.SyntaxKind.Decorator);
}

/** Whether the file declaring `node` compiles under `experimentalDecorators`
 * (LoadResult.typeWorld.legacyDecoratorFiles): its decorators take the legacy
 * calling convention, evaluation order and descriptor rules. */
export function isLegacyDecoratorSite(lowerer: Lowerer, node: ts.Node): boolean {
  if (lowerer.legacyDecoratorFiles === null) return false;
  return lowerer.legacyDecoratorFiles.has(ts.getSourceFileOfNode(node).fileName);
}

/** The AMBIENT name a decorator expression's evaluation throws on, or
 * null. Node erases ambient declarations (`declare let dec: any`,
 * `declare const instance: T`, `declare function dec<T>(t: T): T`), so
 * reading the name is a ReferenceError. Factory spellings ride along —
 * `@dec(...)` evaluates the CALLEE before any argument — and property
 * chains throw at their ROOT (`@instance.decorate` reads `instance`
 * first). */
function ambientDecoratorThrowNameOf(lowerer: Lowerer, dExpr: ts.Expression): string | null {
  let e: ts.Expression = dExpr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const target = ts.isCallExpression(e) ? e.expression : e;
  const root = ambientUndefVarRootOf(lowerer, target);
  if (root) return root.text;
  let callee: ts.Expression = target;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (ts.isIdentifier(callee) && ambientUndefinedFnSymbolOf(lowerer, callee) !== null)
    return callee.text;
  return null;
}

/** The guaranteed decoration THROW of a decorated class, or null. Walks
 * the class definition's evaluation-order items — class decorators
 * (source order), the heritage expression, then per member in body
 * order its decorators and computed key (the verified TC39/tsc-downlevel
 * order) — and answers the first AMBIENT decorator name, provided every
 * item BEFORE it is provably effect-free and non-throwing: bare
 * identifier decorators over defined values (a pure read), an absent /
 * `null` / bare-identifier heritage, literal or bare-identifier
 * computed keys. Anything richer (factory calls over defined values,
 * property-access reads, computed-key calls) stops the proof — the
 * named fences answer instead. */
export function guaranteedDecorationThrow(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
): { name: string; node: ts.Decorator } | null {
  const decoratorVerdict = (
    d: ts.Decorator,
  ): { name: string; node: ts.Decorator } | "effectFree" | "opaque" => {
    const name = ambientDecoratorThrowNameOf(lowerer, d.expression);
    if (name !== null) return { name, node: d };
    const e = withoutParentheses(d.expression);
    // A bare identifier over a DEFINED value: a pure read.
    if (ts.isIdentifier(e)) return "effectFree";
    return "opaque";
  };
  for (const d of decoratorNodesOf(decl)) {
    const v = decoratorVerdict(d);
    if (v === "opaque") return null;
    if (v !== "effectFree") return v;
  }
  const heritage = extendsElementOf(decl)?.expression;
  if (heritage) {
    const h = withoutParentheses(heritage);
    if (h.kind !== ts.SyntaxKind.NullKeyword && !ts.isIdentifier(h)) return null;
  }
  for (const member of decl.members.nodes) {
    for (const d of decoratorNodesOf(member)) {
      const v = decoratorVerdict(d);
      if (v === "opaque") return null;
      if (v !== "effectFree") return v;
    }
    const name = (member as { name?: ts.PropertyName }).name;
    if (name && ts.isComputedPropertyName(name)) {
      const k = withoutParentheses(name.expression);
      const literalKey = ts.isStringLiteralLike(k) || ts.isNumericLiteral(k) || ts.isIdentifier(k);
      if (!literalKey) return null;
    }
  }
  return null;
}

export function collectClassShape(lowerer: Lowerer, decl: ts.ClassDeclaration): void {
  // A native class extending an island class has no native shape (NI-5b).
  if (isIslandSubclassDecl(decl)) return;
  if (
    lowerer.classes.has(lowerer.classNamer(decl)) ||
    lowerer.collectingClassDeclarations.has(decl)
  )
    return;
  lowerer.collectingClassDeclarations.add(decl);
  try {
    collectClassShapeDeferring(lowerer, decl);
  } finally {
    lowerer.collectingClassDeclarations.delete(decl);
  }
}

function collectClassShapeDeferring(lowerer: Lowerer, decl: ts.ClassDeclaration): void {
  const symbol = lowerer.collectDeferring(
    () => declSymbolOf(lowerer, decl),
    () => {
      // flushDeferred runs this collector again when a reference reaches
      // the class. Another reference may have collected it in the meantime:
      // the table then already holds its ClassInfo, and collecting again
      // would replace the entry while pushing a second one onto the base's
      // subclasses — both copies then reach the dynamic dispatch, which
      // generates each %class.view helper twice (SC9001).
      if (lowerer.classes.has(lowerer.classNamer(decl))) return;
      // A forward type reference can demand this class before collection
      // reaches its earlier base declaration. Collect that dependency first;
      // a later same-file base remains subject to the runtime order boundary.
      const heritage = decl.heritageClauses?.nodes.find(
        (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
      )?.types?.nodes[0]?.expression;
      const reference =
        heritage && ts.isPropertyAccessExpression(heritage) ? heritage.name : heritage;
      const baseSymbol =
        reference && ts.isIdentifier(reference) ? lowerer.resolveValueSymbol(reference) : undefined;
      const baseDeclaration = baseSymbol
        ? baseSymbol.declarations.find(ts.isClassDeclaration)
        : undefined;
      if (
        baseDeclaration &&
        !lowerer.isStdlibSymbol(baseSymbol ?? undefined) &&
        !ts.getSourceFileOfNode(baseDeclaration).isDeclarationFile &&
        (ts.getSourceFileOfNode(baseDeclaration) !== ts.getSourceFileOfNode(decl) ||
          ts.tokenStartOfNode(baseDeclaration) < ts.tokenStartOfNode(decl))
      )
        lowerer.collectClassShape(baseDeclaration);
      lowerer.collectClassShapeInner(decl);
    },
  );
  // Typed receivers and module retention know the class only by its
  // qualified IR name — index the deferral under it too.
  if (symbol) lowerer.deferredClassByName.set(lowerer.classNamer(decl), symbol);
  // A poisoned class containing a static BLOCK or a DECORATOR must report
  // EAGERLY: deferral's premise ("an unreached broken declaration costs
  // nothing") fails here — Node runs the block (and calls the decorator)
  // when the class statement evaluates, referenced or not, so dropping the
  // declaration without a diagnostic would drop observable side effects (the
  // classStaticBlock13/28 miscompiles).
  const hasDeclTimeCode = (n: ts.Node): boolean =>
    ts.isClassStaticBlockDeclaration(n) ||
    ((n as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []).some(
      (m) => m.kind === ts.SyntaxKind.Decorator,
    );
  if (symbol && (hasDeclTimeCode(decl) || decl.members.nodes.some(hasDeclTimeCode))) {
    lowerer.reportDeferred(symbol);
  }
  // A poisoned BASE this class EXTENDS must report EAGERLY for the same
  // reason: the derived statement evaluates its heritage when module
  // init reaches it (these are top-level declarations), and the base's
  // fence is the COMPILER's, not Node's — Node defines the base fine and
  // runs on — so a deferred trap there is a manufactured divergence, not
  // the Node-parity deferral is licensed by (classFieldSuperAccessibleJs2:
  // the binary refused at `class D extends C` where Node prints five
  // lines). Leaf poisoned classes stay deferred — only the extends edge
  // reports. Resolution runs under the collect pass's guard (this is
  // collectProgram), so the lookup neither flushes nor fences.
  {
    const baseIdent = decl.heritageClauses?.nodes
      .find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
      ?.types?.nodes.map((t) => t.expression)
      .filter(ts.isIdentifier)[0];
    const baseSym = baseIdent ? lowerer.resolveValueSymbol(baseIdent) : null;
    if (baseSym) lowerer.reportDeferred(baseSym);
  }
}

function inferredEmptyCollectionFieldType(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
  field: string,
  initializer: ts.Expression,
): IrType | null {
  if (
    !ts.isNewExpression(initializer) ||
    (initializer.arguments?.nodes.length ?? 0) !== 0 ||
    !ts.isIdentifier(initializer.expression)
  )
    return null;
  const collection = initializer.expression.text;
  if (collection !== "Map" && collection !== "Set") return null;
  const symbol = lowerer.checker.getSymbolAtLocation(initializer.expression);
  if (!lowerer.isStdlibSymbol(symbol)) return null;
  const mapKeys: IrType[] = [];
  const mapValues: IrType[] = [];
  const setElements: IrType[] = [];
  const mappedArgument = (argument: ts.Expression): IrType | null => {
    const type = lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(argument));
    const mapped = lowerer.mapTypeOf(type);
    // Inferred JS collection fields keep functions in checked slots.
    if (
      !mapped ||
      mapped.kind === "dyn" ||
      mapped.kind === "void" ||
      mapped.kind === "func" ||
      isUnitType(mapped)
    )
      return null;
    return mapped;
  };
  const visit = (node: ts.Node): "skip" | undefined => {
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return "skip";
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression))
      return undefined;
    const receiver = node.expression.expression;
    if (
      !ts.isPropertyAccessExpression(receiver) ||
      receiver.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      receiver.name.text !== field
    ) {
      return undefined;
    }
    if (
      collection === "Map" &&
      node.expression.name.text === "set" &&
      node.arguments.nodes.length === 2
    ) {
      const key = mappedArgument(node.arguments.nodes[0]!);
      const value = mappedArgument(node.arguments.nodes[1]!);
      if (
        key !== null &&
        value !== null &&
        isSupportedMapKey(
          key,
          key.kind === "union" ? lowerer.unions.get(key.unionId)?.arms : undefined,
        ) &&
        isSupportedMapValue(value)
      ) {
        mapKeys.push(key);
        mapValues.push(value);
      }
    }
    if (
      collection === "Set" &&
      (node.expression.name.text === "add" ||
        node.expression.name.text === "has" ||
        node.expression.name.text === "delete") &&
      node.arguments.nodes.length === 1
    ) {
      const element = mappedArgument(node.arguments.nodes[0]!);
      if (
        element !== null &&
        isSupportedSetElem(
          element,
          element.kind === "union" ? lowerer.unions.get(element.unionId)?.arms : undefined,
        )
      )
        setElements.push(element);
    }
    return undefined;
  };
  for (const member of decl.members.nodes) {
    const body =
      ts.isConstructorDeclaration(member) || ts.isMethodDeclaration(member) || ts.isAccessor(member)
        ? member.body
        : undefined;
    if (body !== undefined) ts.walkPreorder(body, visit);
  }
  const unique = (types: readonly IrType[]): IrType | null => {
    const first = types[0];
    return first !== undefined && types.every((type) => typeEquals(type, first)) ? first : null;
  };
  if (collection === "Map") {
    const key = unique(mapKeys);
    const value = unique(mapValues);
    return key !== null && value !== null ? { kind: "map", key, value } : null;
  }
  const element = unique(setElements);
  return element !== null ? { kind: "set", elem: element } : null;
}

/** In an untyped JavaScript class the checker's inferred field type names
 * the values it saw at the sites it weighed (usually a LATER write), while
 * the program may store `undefined` at ANY assignment site — the lazy-init
 * `this["~dispatch"] = void 0` that the constructor writes and a reset
 * method writes again. Node stores whatever each assignment gives, so the
 * layout must admit every value the program writes: an own field some
 * assignment gives a bare unit value widens to the undefined-armed union
 * (trust-but-verify — the inference never narrows the runtime value) and
 * its reads keep the stored union (ClassInfo.runtimeOptionalFields). */
function widenJsFieldsForUndefinedWrites(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
  fields: Map<string, IrType>,
  fieldOrder: ClassInfo["fieldOrder"],
  runtimeOptionalFields: Set<string>,
): void {
  const own = new Set(fieldOrder.filter((f) => f.redeclared !== true).map((f) => f.name));
  if (own.size === 0) return;
  const widen = (name: string, rhs: ts.Expression): void => {
    if (!own.has(name)) return;
    const current = fields.get(name);
    if (current === undefined || current.kind === "dyn" || isUnitType(current)) return;
    const rhsT = lowerer.typeOf(rhs);
    if ((rhsT.flags & ts.TypeFlags.Undefined) === 0) return;
    // The inferred type may already admit undefined (the checker weighed
    // the reset method's unit write): the slot is honest, but reads that
    // narrow back to the stem still need the stored union.
    if (current.kind === "union" && lowerer.armTag(current.unionId, UNDEFINED_T) >= 0) {
      runtimeOptionalFields.add(name);
      return;
    }
    const widened = lowerer.withUndefinedArmOf(current);
    if (widened === null) return;
    fields.set(name, widened);
    const entry = fieldOrder.find((f) => f.name === name);
    if (entry) entry.type = widened;
    runtimeOptionalFields.add(name);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = node.left;
      if (
        ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(left.name)
      ) {
        widen(left.name.text, node.right);
      } else if (
        ts.isElementAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        const key = left.argumentExpression;
        const name = classSymbolKeyOf(lowerer, key)?.fieldName ?? lowerer.foldedStringKeyOf(key);
        if (name !== null) widen(name, node.right);
      }
    }
    // A nested function or class has its own `this`; arrows do not.
    if (ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))
      return;
    ts.forEachChild(node, visit);
  };
  for (const member of decl.members.nodes) {
    if (
      ts.isMethodDeclaration(member) ||
      ts.isConstructorDeclaration(member) ||
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member)
    ) {
      if (member.body) visit(member.body);
    } else if (ts.isPropertyDeclaration(member) && member.initializer) {
      visit(member.initializer);
    }
  }
}

/** Whether `expr` names a member of a namespace binding without evaluating
 * anything: a dotted chain of identifiers (`a.B`, `a.b.C`) or string-literal
 * element accesses (`a["B"]`), never a computed key, call, or `this`. The
 * heritage path resolves such a member statically, so the expression is not
 * evaluated at the class statement; anything with a possible effect keeps
 * the computed-expression fence. */
function sideEffectFreeHeritageMember(expr: ts.Expression): boolean {
  let current: ts.Expression = expr;
  for (;;) {
    if (ts.isPropertyAccessExpression(current)) {
      if (current.questionDotToken !== undefined) return false;
      current = current.expression;
      continue;
    }
    if (ts.isElementAccessExpression(current)) {
      if (current.questionDotToken !== undefined) return false;
      const key = current.argumentExpression;
      if (!ts.isStringLiteralLike(key)) return false;
      current = current.expression;
      continue;
    }
    return ts.isIdentifier(current);
  }
}

/** The root binding of a member heritage expression (`dep.a.B` ->
 * `dep`), or null when the chain does not start at an identifier. */
function heritageRootIdentifier(expr: ts.Expression): ts.Identifier | null {
  let current: ts.Expression = expr;
  for (;;) {
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      current = current.expression;
      continue;
    }
    return ts.isIdentifier(current) ? current : null;
  }
}

/** The import statement whose execution binds `node` (`import x = N`,
 * `import * as ns from "m"`, `import { x } from "m"`), walking up from the
 * binding node; null for a declaration outside an import statement. */
function importStatementContaining(
  node: ts.Node,
): ts.ImportDeclaration | ts.ImportEqualsDeclaration | null {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (ts.isImportDeclaration(current) || ts.isImportEqualsDeclaration(current)) return current;
    if (ts.isSourceFile(current) || ts.isBlock(current)) return null;
  }
  return null;
}

/** Whether the binding `root` holds a value before the class `decl`
 * evaluates. An ESM import declaration's alias is hoisted and initialized
 * before the module's statements; an `import x = N` alias is assigned where
 * its statement runs, so it must precede the class like a variable; a
 * same-module variable must be declared with an initializer in a statement
 * that precedes the class. A binding declared in another module is
 * initialized by that module's evaluation. */
function heritageBindingInitializedBefore(
  lowerer: Lowerer,
  root: ts.Identifier,
  decl: ts.ClassLikeDeclaration,
): boolean {
  const symbol = lowerer.checker.getSymbolAtLocation(root);
  if (symbol === undefined) return true;
  // An import alias's symbol often carries no valueDeclaration (the checker
  // binds the alias to its import clause); the declaration list names the
  // node that binds it — `import x = N`, `import * as ns`, `import { x }`.
  const declaration = symbol.valueDeclaration ?? symbol.declarations[0];
  if (declaration === undefined) return true;
  const declarationNode = declaration as unknown as ts.Node;
  const declarationFile = ts.getSourceFileOfNode(declarationNode);
  if (declarationFile !== ts.getSourceFileOfNode(decl)) return true;
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    // `import x = N` emits `var x = N` where its statement runs — a class
    // above the statement reads an uninitialized binding and Node throws —
    // while a plain ESM import is hoisted and initialized before any
    // statement of the module.
    const statement = importStatementContaining(declarationNode);
    if (statement === null || ts.isImportDeclaration(statement)) return true;
    return ts.tokenStartOfNode(statement) < ts.tokenStartOfNode(decl);
  }
  if (!ts.isVariableDeclaration(declarationNode)) return true;
  const statement = declarationNode.parent?.parent;
  if (statement === undefined || !ts.isVariableStatement(statement)) return true;
  if (statement.parent !== ts.getSourceFileOfNode(decl)) return true;
  if (declarationNode.initializer === undefined) return false;
  return ts.tokenStartOfNode(statement) < ts.tokenStartOfNode(decl);
}

export function collectClassShapeInner(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
  jsNameOverride?: string,
  inst?: {
    path: InstantiationPath;
    family: ClassInfo;
    name: string;
    bindings: Map<ts.Symbol, IrType>;
    tsBindings: Map<ts.Symbol, ts.Type>;
    typeArgsText: string;
    ordinal: number;
  },
  /** MIXIN instantiation mode (lower-mixins.ts): the class inside a
   * mixin function, collected per call site — `base` is the ARGUMENT
   * class (the heritage clause names the mixin's parameter and is
   * resolved here, never through the loop below), `name` the
   * position-derived instance name. */
  mixin?: {
    base: ClassInfo;
    name: string;
    call: ts.CallExpression;
    bindings: Map<ts.Symbol, IrType>;
    context: string;
    ordinal: number;
  },
): void {
  {
    // A base with no prototype of its own (`class C extends Proxy {}`): Node's
    // definition throws a TypeError where the class is written, so the refusal
    // is raised here, before any other heritage path can compile the class.
    for (const clause of decl.heritageClauses?.nodes ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      const element = clause.types.nodes[0];
      if (element === undefined) continue;
      const base = element.expression as ts.Expression | undefined;
      if (base !== undefined && namesNonConstructorBuiltinBase(lowerer, base))
        lowerer.unsupportedTypeError(
          "SC1090",
          element,
          builtinSubclassRefusal(ts.getTextOfNode(base)),
        );
    }
    // Anonymous class EXPRESSIONS are ordinary (their .name follows
    // NamedEvaluation — jsNameOverride carries it). The one legal
    // nameless class DECLARATION is `export default class {}` — its
    // symbol is the module's default export (declSymbolOf) and it
    // registers under classNamer's "%anon" spelling (unique per file).
    if (!decl.name && ts.isClassDeclaration(decl) && declSymbolOf(lowerer, decl) === undefined) {
      lowerer.unsupported("SC1090", decl, "anonymous classes");
    }
    // Decorators are declaration-time CALLS (they run when the class
    // statement evaluates and may replace the declaration outright).
    // CLASS decorators lower statically (collected here, analyzed
    // post-collection, emitted in %init at the class statement's
    // position — see ClassDecorationInfo). A decoration that PROVABLY
    // throws before anything else evaluates (an ambient decorator name,
    // the corpus's dominant shape — class-level or MEMBER-level) makes
    // the whole declaration a shell whose %init is exactly the throw.
    // Remaining MEMBER decorators stay named fences — a method/field
    // replacement would have to rebind vtable slots and initializer
    // chains at declaration time, and the standard context object
    // (addInitializer, access) has no static story yet. Parameter
    // decorators are not valid ES decorators — the checker rejects
    // them first.
    const classDecoratorNodes: ts.Decorator[] = [];
    const legacyMembers: LegacyMemberDecoration[] = [];
    const legacyCtorParameters: LegacyParameterDecoration[] = [];
    const legacyDecorators = isLegacyDecoratorSite(lowerer, decl);
    {
      classDecoratorNodes.push(...decoratorNodesOf(decl));
      const decoratedMembers = decl.members.nodes.filter((m) => decoratorNodesOf(m).length > 0);
      // A constructor parameter decorator is a decoration event of its own
      // (tsc emits `__param` entries even with no class decorator).
      const hasParameterDecorators = decl.members.nodes.some((member) =>
        (
          (member as { parameters?: ts.NodeArray<ts.ParameterDeclaration> }).parameters?.nodes ?? []
        ).some((parameter) =>
          ((parameter as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []).some(
            (m) => m.kind === ts.SyntaxKind.Decorator,
          ),
        ),
      );
      if (
        classDecoratorNodes.length > 0 ||
        decoratedMembers.length > 0 ||
        (legacyDecorators && hasParameterDecorators)
      ) {
        // Node itself cannot execute decorator syntax in a JavaScript
        // source (V8 has not shipped the proposal; the type-stripping
        // loaders leave `@dec` in place) — there is no runtime behavior
        // to be exact against.
        if (isJsSourceFile(ts.getSourceFileOfNode(decl))) {
          lowerer.unsupported(
            "SC1090",
            (classDecoratorNodes[0] ??
              (decoratedMembers.length > 0
                ? decoratorNodesOf(decoratedMembers[0]!)[0]
                : undefined) ??
              (
                (decl.members.nodes[0] as { parameters?: ts.NodeArray<ts.ParameterDeclaration> })
                  .parameters?.nodes ?? []
              ).flatMap((parameter) =>
                (
                  (parameter as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []
                ).filter((m) => m.kind === ts.SyntaxKind.Decorator),
              )[0] ??
              decl)!,
            "decorators in JavaScript sources (V8 has not shipped decorators — Node cannot execute this file)",
          );
        }
        // The guaranteed-throw SHELL: declarations only (expressions
        // lower their throw at the expression — lowerClassExpression),
        // never instantiations/mixins (they share a family declaration).
        if (
          inst === undefined &&
          mixin === undefined &&
          !legacyDecorators &&
          ts.isClassDeclaration(decl) &&
          decl.typeParameters === undefined
        ) {
          const thrown = guaranteedDecorationThrow(lowerer, decl);
          if (thrown) {
            const className = lowerer.classNamer(decl);
            const info: ClassInfo = {
              def: {
                name: className,
                jsName: jsNameOverride ?? decl.name?.text ?? "",
                fields: [],
                loc: locOf(decl),
              },
              fields: new Map(),
              fieldOrder: [],
              methods: new Map(),
              decl,
              ctor: null,
              ctorParams: [],
              base: null,
              subclasses: [],
              throwingSetters: [],
              staticFields: [],
              decorationThrows: { name: thrown.name },
              // The existing ambientThrow emission (lowerClassDecoration)
              // owns the %init: earlier expressions are all pure reads,
              // so the throw is the first observable effect.
              classDecorators: {
                nodes: [thrown.node],
                shapes: [{ kind: "ambientThrow", name: thrown.name }],
              },
            };
            lowerer.classes.set(className, info);
            const classSymbol = decl.name
              ? lowerer.checker.getSymbolAtLocation(decl.name)
              : declSymbolOf(lowerer, decl);
            if (classSymbol) lowerer.classBySymbol.set(classSymbol, info);
            return;
          }
        }
        const parameterDecoratorsOf = (member: ts.Node): LegacyParameterDecoration[] => {
          const parameters =
            (member as { parameters?: ts.NodeArray<ts.ParameterDeclaration> }).parameters?.nodes ??
            [];
          const found: LegacyParameterDecoration[] = [];
          for (let index = 0; index < parameters.length; index++) {
            const decorators = (
              (parameters[index] as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []
            ).filter((m): m is ts.Decorator => m.kind === ts.SyntaxKind.Decorator);
            if (decorators.length > 0) found.push({ index, decorators });
          }
          return found;
        };
        // tsc decorates an accessor PROPERTY once, at its first declaration:
        // a getter's member decorator and a setter's parameter decorators
        // form one array (member decorators first, then __param entries).
        const accessorGroups = new Map<
          string,
          {
            first: ts.GetAccessorDeclaration | ts.SetAccessorDeclaration;
            /** The declaration carrying the member decorators: tsc emits the
             * pair's single decoration at that declaration's position (a
             * setter's parameter decorators alone keep the first
             * declaration's position). */
            memberDecorated: ts.GetAccessorDeclaration | ts.SetAccessorDeclaration | null;
            decorators: ts.Decorator[];
            parameters: LegacyParameterDecoration[];
          }
        >();
        if (legacyDecorators)
          for (const member of decl.members.nodes) {
            if (!ts.isGetAccessorDeclaration(member) && !ts.isSetAccessorDeclaration(member))
              continue;
            if (
              ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) === true
            )
              continue;
            const name =
              ts.isIdentifier(member.name) ||
              ts.isStringLiteral(member.name) ||
              ts.isNumericLiteral(member.name)
                ? member.name.text
                : null;
            if (name === null) continue;
            const decorators = decoratorNodesOf(member);
            const parameters = ts.isSetAccessorDeclaration(member)
              ? parameterDecoratorsOf(member)
              : [];
            if (decorators.length === 0 && parameters.length === 0) continue;
            const group = accessorGroups.get(name);
            if (group === undefined)
              accessorGroups.set(name, {
                first: member,
                memberDecorated: decorators.length > 0 ? member : null,
                decorators: [...decorators],
                parameters: [...parameters],
              });
            else {
              group.decorators.push(...decorators);
              group.parameters.push(...parameters);
              if (decorators.length > 0) group.memberDecorated = member;
            }
          }
        if (legacyDecorators) {
          // Constructor parameter decorators apply with the class decorations
          // (`__param(i, d)` entries on the class's `__decorate`), even when
          // no class decorator exists.
          // Overload signatures precede the implementation; the parameter
          // decorators live on the implementation (with a body).
          const constructor =
            decl.members.nodes.find(
              (member): member is ts.ConstructorDeclaration =>
                ts.isConstructorDeclaration(member) && member.body !== undefined,
            ) ??
            decl.members.nodes.find((member): member is ts.ConstructorDeclaration =>
              ts.isConstructorDeclaration(member),
            );
          if (constructor !== undefined) {
            const entries = parameterDecoratorsOf(constructor);
            // A parameter decorator can install a validating setter on the
            // prototype for its parameter property. With constructor-assigned
            // fields Node's `this.x = x` goes through that setter, but
            // compiled parameter-property initialization writes the field
            // directly, so the pattern is refused there.
            if (
              entries.length > 0 &&
              lowerer.parameterPropertiesFirst?.has(
                ts.getSourceFileOfNode(constructor).fileName,
              ) === true
            )
              for (const entry of entries) {
                const parameter = constructor.parameters.nodes[entry.index]!;
                const isParameterProperty = (
                  (parameter as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []
                ).some((modifier) =>
                  [
                    ts.SyntaxKind.PublicKeyword,
                    ts.SyntaxKind.PrivateKeyword,
                    ts.SyntaxKind.ProtectedKeyword,
                    ts.SyntaxKind.ReadonlyKeyword,
                  ].includes(modifier.kind),
                );
                if (isParameterProperty)
                  lowerer.unsupported(
                    "SC1090",
                    entry.decorators[0]!,
                    "constructor parameter decorators on a parameter property in a project whose fields are assigned in the constructor (useDefineForClassFields: false or a target below ES2022; a decorator-installed prototype accessor would be bypassed by the compiled field write)",
                  );
              }
            legacyCtorParameters.push(...entries);
          }
        }
        const legacyDecoratedMembers = legacyDecorators
          ? decl.members.nodes.filter(
              (m) => decoratorNodesOf(m).length > 0 || parameterDecoratorsOf(m).length > 0,
            )
          : decoratedMembers;
        if (
          legacyDecorators &&
          legacyDecoratedMembers.length > 0 &&
          (!ts.isClassDeclaration(decl) || decl.typeParameters !== undefined)
        )
          lowerer.unsupported(
            "SC1090",
            (decoratorNodesOf(legacyDecoratedMembers[0]!)[0] ??
              parameterDecoratorsOf(legacyDecoratedMembers[0]!)[0]!.decorators[0])!,
            'member decorators under "experimentalDecorators" on a class expression or a generic class (only a top-level class declaration has one decoration event)',
          );
        // tsc emits the instance group in declaration order, then the static
        // group in declaration order.
        const legacyInstanceMembers: LegacyMemberDecoration[] = [];
        const legacyStaticMembers: LegacyMemberDecoration[] = [];
        for (const member of legacyDecoratedMembers) {
          // The constructor's parameter decorators are collected above and
          // applied with the class decorations.
          if (ts.isConstructorDeclaration(member)) continue;
          const decorators = decoratorNodesOf(member);
          const dec = decorators[0];
          const kind = ts.isMethodDeclaration(member)
            ? "method decorators"
            : ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)
              ? "accessor decorators"
              : ts.isPropertyDeclaration(member)
                ? member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AccessorKeyword)
                  ? "auto-accessor decorators"
                  : "field decorators"
                : "member decorators";
          if (legacyDecorators) {
            // Legacy instance METHODS and PROPERTY decorators lower: a method
            // application gets the observed prototype's descriptor, a
            // property application gets `undefined`; parameter decorators
            // ride the member's `__decorate` array. Accessors, static
            // methods, and computed names keep named fences for the next
            // packet.
            const staticMember =
              ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) === true;
            const literalName =
              (ts.isMethodDeclaration(member) ||
                ts.isPropertyDeclaration(member) ||
                ts.isGetAccessorDeclaration(member) ||
                ts.isSetAccessorDeclaration(member)) &&
              (ts.isIdentifier(member.name) ||
                ts.isStringLiteral(member.name) ||
                ts.isNumericLiteral(member.name));
            const parameters = parameterDecoratorsOf(member);
            if (ts.isMethodDeclaration(member) && !staticMember && literalName) {
              legacyInstanceMembers.push({
                kind: "method",
                member,
                decorators,
                name: (member.name as ts.Identifier | ts.StringLiteral | ts.NumericLiteral).text,
                static: false,
                parameters,
              });
              continue;
            }
            if (ts.isPropertyDeclaration(member) && literalName) {
              const entry: LegacyMemberDecoration = {
                kind: "property",
                member,
                decorators,
                name: (member.name as ts.Identifier | ts.StringLiteral | ts.NumericLiteral).text,
                static: staticMember,
                parameters: [],
              };
              (staticMember ? legacyStaticMembers : legacyInstanceMembers).push(entry);
              continue;
            }
            if (
              (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
              !staticMember &&
              literalName
            ) {
              const name = (member.name as ts.Identifier | ts.StringLiteral | ts.NumericLiteral)
                .text;
              const group = accessorGroups.get(name);
              // One event per property, at its FIRST declaration; the other
              // half only contributes its decorators/parameters to the group.
              if (group === undefined || (group.memberDecorated ?? group.first) !== member)
                continue;
              // tsc emits the accessor pair's single decoration only when a
              // member decorator exists; setter parameter decorators alone
              // produce no decoration at all.
              if (group.decorators.length === 0) continue;
              legacyInstanceMembers.push({
                kind: "accessor",
                member: group.memberDecorated ?? group.first,
                decorators: group.decorators,
                name,
                static: false,
                parameters: group.parameters,
              });
              continue;
            }
            const at = dec ?? parameters[0]!.decorators[0]!;
            lowerer.unsupported(
              "SC1090",
              at,
              staticMember
                ? `${kind} on a static member under "experimentalDecorators" (static method and accessor decoration lands with the next packet)`
                : `${kind} under "experimentalDecorators" (instance methods and properties lower in this change; accessors and computed names land next)`,
            );
            continue;
          }
          lowerer.unsupported(
            "SC1090",
            dec!,
            `${kind} (the standard context object and member replacement have no static lowering — class decorators and provably-throwing ambient decorations compile)`,
          );
        }
        legacyMembers.push(...legacyInstanceMembers, ...legacyStaticMembers);
      }
      if (classDecoratorNodes.length > 0) {
        // Each evaluation of a class EXPRESSION decorates a freshly
        // minted class; only once-evaluated declarations have a single
        // decoration event to lower.
        if (!ts.isClassDeclaration(decl)) {
          lowerer.unsupported(
            "SC1090",
            classDecoratorNodes[0]!,
            "decorators on class expressions (each evaluation decorates a distinct class)",
          );
        }
        // A generic class declares ONCE in JS (one decoration event over
        // the one runtime Box) but compiles per instantiation here — the
        // family object is never constructed and the instantiations were
        // never individually decorated.
        if (decl.typeParameters !== undefined) {
          lowerer.unsupported(
            "SC1090",
            classDecoratorNodes[0]!,
            "decorators on generic classes (JS decorates the one runtime class; the compiled family instantiates per type argument)",
          );
        }
      }
    }
    // An abstract class is a class nothing constructs directly — tsc
    // rejects `new` on it (through class values too), so no runtime
    // trap exists to lower. It collects like any class; only the flag
    // is recorded (abstract MEMBERS are per-member, below).
    const abstractClass =
      ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) === true;
    // A GENERIC class declaration collects as its FAMILY (statics + the
    // instanceof interval; no instance members — those collect per
    // instantiation, `inst` set). Generic class EXPRESSIONS stay fenced:
    // each evaluation mints a distinct class in JS, and a distinct
    // FAMILY of classes has no once-evaluated story.
    const familyMode = decl.typeParameters !== undefined && inst === undefined;
    if (familyMode && !ts.isClassDeclaration(decl)) {
      lowerer.unsupported("SC1090", decl, "generic class expressions");
    }
    const className = inst ? inst.name : mixin ? mixin.name : lowerer.classNamer(decl); // program-wide qualified name

    // Collection follows module order for runtime heritage. Ordinary
    // instances use the family as their storage base; generic heritage
    // resolves a concrete base under each instance's type bindings.
    const computedBase = lowerer.computedClassBases.get(lowerer.classNamer(decl));
    let base: ClassInfo | null = inst
      ? inst.family
      : mixin
        ? mixin.base
        : (computedBase?.classInfo ?? null);
    let genericBase: ts.ExpressionWithTypeArguments | undefined;
    let callableBase: ClassInfo["callableBase"];
    let extendsDate = false;
    let extendsArray: { elem: IrType } | undefined;
    let factoryBaseExpression: ts.Expression | undefined;
    const adoptCallableBase = (expression: ts.Expression): boolean => {
      if (familyMode || inst || mixin) return false;
      if (isJsIteratorGlobal(lowerer, expression)) {
        callableBase = {
          expression,
          constructorId: `%g.${className}.base`,
          prototypeId: `%g.${className}.basePrototype`,
          iterator: true,
        };
        return true;
      }
      if (lowerer.computedCallableBases.has(decl)) {
        callableBase = {
          expression,
          constructorId: `%g.${className}.base`,
          prototypeId: `%g.${className}.basePrototype`,
        };
        return true;
      }
      const signatures = lowerer.checker.getCallSignatures(lowerer.typeOf(expression));
      const source = signatures.length === 1 ? signatures[0]!.declaration : undefined;
      if (
        !source ||
        !isJsSourceFile(ts.getSourceFileOfNode(source)) ||
        !(ts.isFunctionDeclaration(source) || ts.isFunctionExpression(source))
      )
        return false;
      callableBase = {
        expression,
        constructorId: `%g.${className}.base`,
        prototypeId: `%g.${className}.basePrototype`,
      };
      return true;
    };
    const ownGenericBase = inst?.family.genericBase;
    if (inst && ownGenericBase) {
      const mapped = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(ownGenericBase));
      base = mapped?.kind === "object" ? (lowerer.classes.get(mapped.className) ?? null) : null;
      if (!base || base.generic)
        lowerer.unsupported(
          "SC1090",
          ownGenericBase,
          "a generic base whose type arguments have no concrete layout",
        );
    }
    /** The construction refusal of a class whose base has no subclass layout
     * but whose definition lowers (fencesConstructionOnly). */
    let fencedConstruction: ScrDiagnostic | undefined;
    /** The base class of a fenced construction as its checked-dynamic class
     * value (fencedConstruction): the class value's static parent and its
     * prototype's parent, as Node links them without constructing. */
    let fencedBaseValue: IrExpr | undefined;
    for (const clause of inst || mixin || computedBase ? [] : (decl.heritageClauses?.nodes ?? [])) {
      // `implements` is pure type-world: tsc checked the conformance and
      // the clause erases — nothing about the runtime class changes.
      // (Assigning an instance INTO an interface-typed slot is a separate
      // question, owned by the shape-coercion fences at those sites.)
      if (clause.token === ts.SyntaxKind.ImplementsKeyword) continue;
      // An extends element is an ExpressionWithTypeArguments; the type
      // reference form names an interface's base type.
      const element = clause.types.nodes[0];
      const t =
        element !== undefined && ts.isExpressionWithTypeArguments(element) ? element : undefined;
      if (familyMode && t) {
        const reference = ts.isPropertyAccessExpression(t.expression)
          ? t.expression.name
          : t.expression;
        const symbol = ts.isIdentifier(reference)
          ? lowerer.resolveValueSymbol(reference)
          : undefined;
        const familyBase = symbol ? lowerer.classBySymbol.get(symbol) : undefined;
        if (familyBase?.generic) {
          if (symbol && ts.isPropertyAccessExpression(t.expression))
            fenceEarlyNsMemberRef(lowerer, t.expression, symbol);
          base = familyBase;
          genericBase = t;
          continue;
        }
      }
      // `extends events.EventEmitter` — the namespace-member spelling of
      // the ambient emitter base resolves like the named import.
      if (t && ts.isPropertyAccessExpression(t.expression) && ts.isIdentifier(t.expression.name)) {
        const memberSym =
          lowerer.checker.getSymbolAtLocation(t.expression.name) ??
          cjsTableMemberSymbolOf(lowerer, t.expression) ??
          undefined;
        const resolved =
          memberSym && memberSym.flags & ts.SymbolFlags.Alias
            ? lowerer.checker.getAliasedSymbol(memberSym)
            : memberSym;
        const globalError =
          !t.expression.questionDotToken &&
          lowerer.isStdlibGlobal(t.expression.expression, "globalThis")
            ? lowerer.builtinErrorInfoOf(resolved)
            : null;
        if (
          globalError &&
          globalError.def.name !== "%DOMException" &&
          globalError.def.name !== "%AggregateError"
        ) {
          if (t.typeArguments?.nodes) lowerer.unsupported("SC1090", t, "extending generic classes");
          base = globalError;
          continue;
        }
        if (isEventEmitterAsyncResourceSymbol(lowerer, resolved))
          lowerer.unsupported(
            "SC1090",
            t,
            "extending EventEmitterAsyncResource (construct one directly and forward its members, or keep one in a field)",
          );
        const emitterBase = lowerer.builtinEmitterInfoOf(resolved);
        const streamBaseNs = builtinStreamInfoOf(lowerer, resolved);
        if (emitterBase || streamBaseNs) {
          // An EventEmitter's type argument is the listener MAP, a pure
          // typing aid: the emitter base is one runtime class whatever the
          // map says, and the map's keys never reach the layout (Node's
          // own generic erases at runtime), so `extends
          // EventEmitter<MyEvents>` adopts the same base. A stream base's
          // argument IS the element layout, which still has to be concrete.
          if (!emitterBase && t.typeArguments?.nodes)
            lowerer.unsupported("SC1090", t, "extending generic classes");
          base = (emitterBase ?? streamBaseNs)!;
          continue;
        }
        // `class Tower extends Shapes.Cube` — the namespace-qualified
        // base: the member resolves to the registered program class
        // (import= alias chains included), with the source-order guard
        // (the class statement evaluates at its init position; a base
        // block below it would still be uninitialized in Node).
        if (!t.expression.questionDotToken && nsMemberIdentOf(lowerer, t.expression)) {
          if (memberSym) fenceEarlyNsMemberRef(lowerer, t.expression, memberSym);
          const stored = storedClassValueType(lowerer, t.expression);
          const nsBase =
            (resolved ? lowerer.classBySymbol.get(resolved) : undefined) ??
            (stored?.kind === "classval" ? lowerer.classes.get(stored.className) : undefined);
          if (!nsBase) {
            if (adoptCallableBase(t.expression)) continue;
            lowerer.unsupported(
              "SC1090",
              t,
              `extending the namespace member '${t.expression.name.text}' (no class lowering)`,
            );
          }
          if (t.typeArguments?.nodes) lowerer.unsupported("SC1090", t, "extending generic classes");
          base = nsBase;
          continue;
        }
        // `Common.O = class extends Common.I {}` — the base is a
        // PROPERTY-ASSIGNED class expression (the salsa expando form and
        // its CJS spellings `exports.I` / `module.exports.I`): the
        // member's single top-level assignment pins the class, so the
        // base resolves like a declaration. Source order guards the
        // same-file case — Node evaluates the extends clause at THIS
        // statement, and a base assigned below it is still undefined
        // here (TypeError at runtime; the fence is the honest answer).
        // Reassigned properties never reach this branch (the resolver
        // answers null for them) and keep the computed-expression fence:
        // the runtime base is whichever assignment ran last.
        if (!t.expression.questionDotToken) {
          const propBase = propertyAssignedClassInfoOf(lowerer, memberSym);
          if (propBase) {
            if (t.typeArguments?.nodes)
              lowerer.unsupported("SC1090", t, "extending generic classes");
            const baseDecl = propBase.decl;
            if (
              baseDecl != null &&
              ts.getSourceFileOfNode(baseDecl) === ts.getSourceFileOfNode(decl) &&
              ts.tokenStartOfNode(baseDecl) > ts.tokenStartOfNode(decl)
            ) {
              lowerer.unsupported(
                "SC1090",
                t,
                `extending '${ts.getTextOfNode(t.expression)}' above the statement that assigns it (the property is still undefined when this class evaluates — Node throws here; assign the base first)`,
              );
            }
            base = propBase;
            continue;
          }
          // The REASSIGNED spelling of the same family gets its own
          // fence (the generic computed-expression one below would hide
          // what actually blocks it).
          const rebinds =
            memberSym !== undefined &&
            memberSym.declarations.filter(
              (d) => ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken,
            ).length > 1;
          if (rebinds) {
            lowerer.unsupported(
              "SC1090",
              t,
              `extending the reassigned property '${ts.getTextOfNode(t.expression)}' (the runtime base is whichever assignment ran last — bind the class exactly once)`,
            );
          }
        }
      }
      // `class extends class {…} {…}` — a class-EXPRESSION base:
      // collect it recursively (JS evaluates the extends clause first,
      // so its statics queue ahead of the derived class's — the
      // recursion order delivers exactly that).
      if (t && ts.isClassExpression(t.expression)) {
        if (t.typeArguments?.nodes) lowerer.unsupported("SC1090", t, "extending generic classes");
        const baseExpr = lowerer.lowerClassExpressionInfo(t.expression);
        base = baseExpr;
        continue;
      }
      // `class D extends Mixin(Base)` — a MIXIN call as the base: the
      // call's per-site instantiation (its heritage the argument class)
      // is the base — interval nesting, fields, and methods compose
      // through the monomorphized chain (lower-mixins.ts). A call whose
      // callee is NOT a mixin function keeps the computed-expression
      // fence below.
      if (t && ts.isCallExpression(t.expression) && !t.typeArguments?.nodes) {
        const requiredBase = builtinRequireBaseOf(lowerer, t.expression);
        if (requiredBase) {
          base = requiredBase;
          continue;
        }
        const mixinBase = lowerer.mixinCallClassInfoOf(t.expression);
        if (mixinBase) {
          base = mixinBase;
          continue;
        }
        const stored = storedClassValueType(lowerer, t.expression);
        const factoryBase =
          stored?.kind === "classval" ? lowerer.classes.get(stored.className) : undefined;
        if (factoryBase) {
          base = factoryBase;
          factoryBaseExpression = t.expression;
          continue;
        }
      }
      if (
        t &&
        (islandValueOrigin(lowerer.program, t.expression) ||
          (lowerer.nodeIslands !== null &&
            isForeignType(lowerer.nodeIslands, lowerer.typeOf(t.expression), lowerer.checker)))
      ) {
        lowerer.pushDiag(nativeSubclassOfIslandDiag(locOf(t)));
        throw new PoisonError();
      }
      // `class X extends ns.Base` (a class named through a module
      // namespace, the form compiled CommonJS packages write): the property
      // resolves to the class itself, so the base is that class — the same
      // chain an identifier base takes. Only a SIDE-EFFECT-FREE member of
      // the namespace is admitted: the static base is resolved at compile
      // time and the heritage expression is not evaluated at the class
      // statement, so a computed key (`ns[f()]`) or any other evaluation in
      // the expression would silently lose its effects. Those keep the
      // computed-expression fence.
      if (
        t &&
        !t.typeArguments?.nodes &&
        (ts.isPropertyAccessExpression(t.expression) ||
          ts.isElementAccessExpression(t.expression)) &&
        sideEffectFreeHeritageMember(t.expression)
      ) {
        let symbol = lowerer.checker.getSymbolAtLocation(t.expression);
        // `ns["Base"]`: the checker may not resolve an element access, so the
        // member is looked up in the receiver's export table by its
        // (string-literal) name.
        if (
          symbol === undefined &&
          ts.isElementAccessExpression(t.expression) &&
          ts.isStringLiteralLike(t.expression.argumentExpression)
        ) {
          let receiver = lowerer.checker.getSymbolAtLocation(t.expression.expression);
          if (receiver !== undefined && (receiver.flags & ts.SymbolFlags.Alias) !== 0)
            receiver = lowerer.checker.getAliasedSymbol(receiver);
          symbol = receiver
            ?.getExports()
            .get(ts.escapedSymbolName(t.expression.argumentExpression.text));
        }
        if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
          symbol = lowerer.checker.getAliasedSymbol(symbol);
        const info = symbol === undefined ? undefined : lowerer.classBySymbol.get(symbol);
        if (info !== undefined && info.decl !== null) {
          if (info.generic !== undefined)
            lowerer.unsupported(
              "SC1090",
              t,
              `extending the generic class '${info.def.jsName ?? info.def.name}' through '${ts.getTextOfNode(t.expression)}' (its instantiation is not modeled here — extend a non-generic class, or name the base by its instantiated class)`,
            );
          const root = heritageRootIdentifier(t.expression);
          if (root !== null && !heritageBindingInitializedBefore(lowerer, root, decl))
            lowerer.unsupported(
              "SC1090",
              t,
              `extending '${ts.getTextOfNode(t.expression)}' above the statement that initializes its binding (the value is still undefined when this class evaluates — Node throws here; initialize it first)`,
            );
          base = info;
          continue;
        }
      }
      if (!t || !ts.isIdentifier(t.expression)) {
        if (t && adoptCallableBase(t.expression)) continue;
        lowerer.unsupported("SC1090", clause, "extending computed expressions");
      }
      if ((familyMode || inst) && lowerer.isStdlibGlobal(t.expression, "Array"))
        lowerer.unsupported("SC1090", t, "a generic class that extends Array");
      if (!familyMode && !inst && !mixin && lowerer.isStdlibGlobal(t.expression, "Array")) {
        extendsArray = arrayClassBase(lowerer, t);
        refuseArrayClassSpecies(lowerer, decl);
        continue;
      }
      if (!familyMode && !inst && !mixin && lowerer.isStdlibGlobal(t.expression, "Date")) {
        if (t.typeArguments?.nodes) lowerer.unsupported("SC1090", t, "extending generic classes");
        extendsDate = true;
        continue;
      }
      const symbol = lowerer.resolveValueSymbol(t.expression);
      // Extending a REBINDABLE decorated class (analysis already ran —
      // this collection is a class expression or a generic
      // instantiation demanded during lowering): the runtime base is
      // the decoration result, not the declaration. Declared
      // subclasses collected BEFORE analysis meet the same fence from
      // analyzeClassDecoration's subclasses check.
      {
        const directBase = symbol && lowerer.classBySymbol.get(symbol);
        if (directBase && directBase.classDecorators?.valueGlobalId !== undefined) {
          lowerer.unsupported(
            "SC1090",
            t,
            `extending the decorated class '${directBase.def.jsName ?? directBase.def.name}' (its decorators may replace it — the runtime base would be the decoration result)`,
          );
        }
        if (directBase) fenceDecorationThrows(lowerer, directBase, t);
      }
      // `extends DOMException`: the runtime instance carries hidden
      // slots (the legacy code, the cause) BEYOND the ScrError prefix
      // the IR fields describe — a subclass layout would overlap them.
      if (lowerer.builtinErrorInfoOf(symbol)?.def.name === "%DOMException") {
        lowerer.unsupported(
          "SC1090",
          t,
          "extending DOMException (its runtime layout carries hidden slots a subclass would overlap — extend Error and set name/code yourself)",
        );
      }
      // `extends AggregateError`: the errors list is the same kind of
      // hidden runtime slot.
      if (lowerer.builtinErrorInfoOf(symbol)?.def.name === "%AggregateError") {
        lowerer.unsupported(
          "SC1090",
          t,
          "extending AggregateError (its runtime layout carries a hidden errors slot a subclass would overlap — extend Error and keep the list in a field)",
        );
      }
      if (lowerer.builtinErrorInfoOf(symbol)?.def.name === "%AssertionError") {
        lowerer.unsupported(
          "SC1090",
          t,
          "extending AssertionError (its constructor takes an options object the subclass constructor would have to forward — extend Error, or construct AssertionError directly)",
        );
      }
      if (lowerer.builtinErrorInfoOf(symbol)?.def.name === "%SuppressedError") {
        lowerer.unsupported(
          "SC1090",
          t,
          "extending SuppressedError (extend Error and keep error and suppressed in fields)",
        );
      }
      if (isEventEmitterAsyncResourceSymbol(lowerer, symbol))
        lowerer.unsupported(
          "SC1090",
          t,
          "extending EventEmitterAsyncResource (construct one directly and forward its members, or keep one in a field)",
        );
      const named =
        (symbol && lowerer.classBySymbol.get(symbol)) ??
        lowerer.builtinErrorInfoOf(symbol) ??
        lowerer.builtinEmitterInfoOf(symbol) ??
        builtinStreamInfoOf(lowerer, symbol) ??
        builtinEventTargetBaseOf(lowerer, t.expression) ??
        // A const BINDING holding exactly one class (`const B = Animal`,
        // `const B = class {…}`): the base is that class — extends
        // through the alias is the declaration story (a general class
        // VALUE stays fenced: the runtime base would be dynamic).
        exactClassOfReceiver(lowerer, t.expression) ??
        // A require BINDING of a class-expression whole export
        // (`const C = require('./x')` over `module.exports = class {…}`):
        // the alias resolves to the expression's own symbol — the same
        // declaration story, collected on demand.
        propertyAssignedClassInfoOf(lowerer, symbol) ??
        // A const BINDING of a mixin call (`const Tagged = M(Base);
        // class D extends Tagged {}`): the binding pins that call's
        // instantiation — collected on demand (lower-mixins.ts).
        mixinResultBindingClassOf(lowerer, symbol) ??
        (() => {
          const stored = storedClassValueType(lowerer, t.expression);
          return stored?.kind === "classval" ? lowerer.classes.get(stored.className) : null;
        })() ??
        null;
      // `extends Box<number>` — a GENERIC program class as the base: the
      // base is the concrete INSTANTIATION, resolved through the heritage
      // type (mapType registers/reuses `Box%0`). An `any` argument — written
      // or defaulted (`Base<P = any>` left off) — is a concrete argument:
      // the subclass embeds a layout, and every value the checker admits
      // where that parameter appears becomes the checked dynamic.
      if (named?.generic) {
        const instT = lowerer.checker.getTypeAtLocation(t);
        const mappedBase = genericClassInstanceType(
          lowerer,
          named.generic.decl,
          instT,
          undefined,
          true,
        );
        const instBase =
          mappedBase?.kind === "object" ? lowerer.classes.get(mappedBase.className) : undefined;
        if (!instBase || instBase.generic) {
          lowerer.unsupported(
            "SC1090",
            t,
            `extending the generic class '${t.expression.text}' without a compiled concrete instantiation (the type arguments must map — see the instantiation's own diagnostic)`,
          );
        }
        base = instBase;
        continue;
      }
      // A runtime-provided base's type arguments are a pure typing aid: the
      // base is one runtime class whatever they say, as in Node (an
      // EventEmitter's listener map, `extends EventEmitter<Events>`), so the
      // heritage adopts the same base as the spelling without arguments. A
      // built-in class with no base here (`extends Map<string, number>`)
      // takes the refusal below, which names it. A program class that
      // reaches this line with arguments still refuses: its arguments can
      // carry a layout.
      if (t.typeArguments?.nodes && named !== null && named.def.runtime !== true)
        lowerer.unsupported("SC1090", t, "extending generic classes");
      if (named?.extendsArray)
        lowerer.unsupported(
          "SC1090",
          t,
          `extending '${t.expression.text}', a class that extends Array (one level of Array subclass compiles)`,
        );
      base = named;
      if (!base) {
        // A built-in class without a subclass layout, with or without type
        // arguments: the refusal names it and what compiles instead.
        const builtinBase = lowerer.isStdlibSymbol(symbol ?? undefined)
          ? builtinSubclassRefusal(t.expression.text)
          : null;
        // Defining a class does not run a constructor: a class whose whole
        // body is its constructor keeps this refusal for its construction and
        // lets the definition lower (#5450). The base must be a proven
        // constructor: `extends Math` throws at the definition under Node, so
        // the definition-level refusal stands for it.
        if (
          builtinBase !== null &&
          t.typeArguments === undefined &&
          fencesConstructionOnly(decl) &&
          lowerer.checker.getConstructSignatures(lowerer.typeOf(t.expression)).length > 0
        ) {
          fencedConstruction = unsupportedDiag(
            "SC1090",
            locOf(decl.members.nodes.find((member) => ts.isConstructorDeclaration(member)) ?? decl),
            builtinBase,
          );
          // The class value still links to the base Node links it to: the
          // prototype chain (`Object.getPrototypeOf(C.prototype)` is the
          // base's prototype) and the static side (`Object.getPrototypeOf(C)`
          // is the base class) are observable without constructing. Every
          // fenced base is a web stream class, whose checked-dynamic
          // constructor value is available without lowering the heritage
          // expression here (that needs a function context this pass has
          // not).
          const baseKind = webStreamClassKindOf(lowerer, t.expression);
          if (baseKind !== null)
            fencedBaseValue = webStreamClassValue(baseKind, locOf(t.expression));
          // The site is a runtime fence the module carries (inside the
          // constructor), so coverage lists it as deferred to runtime and the
          // build names its refusal once.
          lowerer.runtimeFences.push(fencedConstruction);
          continue;
        }
        // A standard-library value that is no constructor (`extends Math`):
        // Node's definition throws a TypeError, so the refusal here is one.
        if (
          builtinBase !== null &&
          lowerer.checker.getConstructSignatures(lowerer.typeOf(t.expression)).length === 0
        )
          lowerer.unsupportedTypeError("SC1090", t, builtinBase);
        if (t.typeArguments?.nodes)
          lowerer.unsupported("SC1090", t, builtinBase ?? "extending generic classes");
        if (adoptCallableBase(t.expression)) continue;
        // A base whose own collection deferred can still register later
        // (a flush retry with dynamic slots): the derived class retries
        // with it (Lowerer.retryDeferred).
        const diag = unsupportedDiag(
          "SC1090",
          locOf(t),
          builtinBase ?? `extending classes not declared in the program ('${t.expression.text}')`,
        );
        lowerer.retriableDiags.add(diag);
        // A base the program declares but rejected: this rejection is its
        // cascade (localized failure, report-only).
        const rejectedBase = rejectedProgramClassGroup(lowerer, symbol);
        if (rejectedBase !== null) diag.cause = [rejectedBase];
        lowerer.pushDiag(diag);
        throw new PoisonError();
      }
    }

    if (base?.localClass && !perEvaluationClass(decl) && !computedBase && !factoryBaseExpression) {
      const heritage = extendsElementOf(decl);
      if (heritage) factoryBaseExpression = heritage.expression;
      else
        lowerer.unsupported("SC1090", decl, "extending a function-local class outside a function");
    }
    if (lowerer.collectingExprClasses.has(decl)) {
      for (let parent = base; parent; parent = parent.base) {
        if (parent.builtinEventTarget !== undefined) {
          lowerer.unsupported(
            "SC1090",
            decl,
            "classes extending builtin bases as values (the inherited runtime constructor has no class-value adapter)",
          );
        }
      }
    }
    const fields = new Map<string, IrType>(base ? base.fields : []);
    const errorRooted = (() => {
      for (let c = base; c; c = c.base) if (c.builtinError) return true;
      return false;
    })();
    const symbolFields = new Map<ClassSymbolIdentity, string>();
    if (base?.symbolFields)
      for (const [symbol, name] of base.symbolFields) symbolFields.set(symbol, name);
    const symbolMethods = new Map<ClassSymbolIdentity, string>();
    if (base?.symbolMethods)
      for (const [symbol, name] of base.symbolMethods) symbolMethods.set(symbol, name);
    const fieldOrder: ClassInfo["fieldOrder"] = [];
    const erasedFields = new Set<string>();
    const runtimeOptionalFields = new Set<string>(base?.runtimeOptionalFields ?? []);
    const methods = new Map<
      string,
      {
        params: ParamShape[];
        ret: IrType;
        abstract?: true;
        async?: true;
        gen?: NonNullable<IrFunction["generator"]>;
      }
    >();
    const methodEntryFences = new Map<string, ScrDiagnostic>();
    const refusedMembers = new Map<string, RefusedClassMember>();
    const refusedStatics = new Map<string, RefusedClassMember>();
    // Member refusals confine in declaration-level TypeScript classes. A
    // JavaScript class defers its refusals statement by statement already,
    // and a per-evaluation class lowers its members with the expression.
    const confinesMemberRefusals =
      !isJsSourceFile(ts.getSourceFileOfNode(decl)) && !perEvaluationClass(decl);
    const memberDisplay = (name: string): string =>
      `${decl.name?.text ?? className.replace(/^%/, "")}.${name}`;
    /** Refuses the member `key` and keeps its slot: `sig` is the slot's
     * ABI (the inherited one for an override), and the slot's function
     * throws the member's first diagnostic at entry. */
    const refuseMember = (
      key: string,
      name: string,
      sig: { params: ParamShape[]; ret: IrType },
      refused: RefusedClassMember,
      blame: ts.Node,
    ): void => {
      methods.set(key, sig);
      methodEntryFences.set(
        key,
        refused.diags[0] ??
          unsupportedDiag("SC1090", locOf(blame), `the declaration of '${memberDisplay(name)}'`),
      );
      refusedMembers.set(key, refused);
    };
    const returnAdapters = new Map<string, { params: ParamShape[]; ret: IrType; async: boolean }>();
    // Own accessor declarations ("get:x"/"set:x" → node), for the
    // partial-override analysis below (diagnostics need the node).
    const accessorNodes = new Map<string, ts.AccessorDeclaration>();
    /** Non-override methods whose collected return stayed dyn — the
     * symbol-slot refinement retries them after the constructor scan
     * declares this class's OWN symbol-keyed slots. */
    const dynRetMethods = new Map<string, ts.MethodDeclaration>();
    /** The class's own `emit` override in the forwarding shape (emitter-
     * rooted classes only) — recorded here, NEVER in `methods`, so emit
     * calls keep routing through the emitter spoke's dispatch. */
    let emitOverride: EmitOverrideRec | undefined;
    let ctor: ts.ConstructorDeclaration | null = null;
    /** Initializer-less fields whose type cannot hold undefined and whose
     * definite assignment tsc did NOT verify (a `!` assertion, or
     * strictPropertyInitialization off) — checked against the
     * constructor's top-level assignments after the member loop. */
    const unguardedFields: { node: ts.Node; name: string; why: string }[] = [];
    /** Parameter properties, in parameter order — spliced in FRONT of the
     * declared fields after the member loop (Node's layout, probed: the
     * transform hoists their definitions above every declared field). */
    const paramProps: NonNullable<ClassInfo["paramProps"]> = [];

    const staticFields: ClassInfo["staticFields"] = [];
    const staticMethods: NonNullable<ClassInfo["staticMethods"]> = new Map();
    const declaredStatics = new Set<string>();
    const staticBlocks: ts.ClassStaticBlockDeclaration[] = [];
    const runtimeStatics: ts.ClassElement[] = [];
    const runtimePrototypeMembers: ts.ClassElement[] = [];
    // A symbol-keyed static is an own property of the class object under its
    // symbol, which the native static storage cannot answer reflectively:
    // `Object.getOwnPropertySymbols`, `Reflect.get`, `in` and a copy of the
    // class value all read the class object's property table. Joining the
    // runtime-statics path puts every static in that table, so the symbol
    // entries carry the same descriptors Node defines.
    const hasSymbolStatic = decl.members.nodes.some((member) => {
      const name = (member as { name?: ts.PropertyName }).name;
      return (
        name !== undefined &&
        ts.isComputedPropertyName(name) &&
        ts
          .getModifiers(member)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword) === true &&
        classSymbolKeyOf(lowerer, name.expression) !== null
      );
    });
    // A class whose statics reflection replaces or deletes at run time
    // (`Object.defineProperty`, `Object.assign`, `Reflect.deleteProperty`,
    // through the class name or any alias of it): every static entry can
    // change after its statement ran, so calls must read the class object's
    // table instead of the collected method.
    const reflectsStatics = definedThroughReflection(lowerer, decl);
    // Public JS accessors need live constructor descriptors, including
    // receiver-sensitive getters and setters inherited by subclasses.
    const checkedStatics =
      isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
      ((base && hasRuntimeStatics(base)) ||
        reflectsStatics ||
        hasSymbolStatic ||
        decl.members.nodes.some(
          (member) =>
            ts.isAccessor(member) &&
            !ts.isPrivateIdentifier(member.name) &&
            member.modifiers?.nodes.some(
              (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
            ),
        )) &&
      // A private static ACCESSOR has no native storage yet, and a private
      // static method that reads `arguments` would lose the arguments past
      // its parameters when called through its value (`this.#m` returned by
      // a getter): keep such a class on the static path, whose public
      // static accessors refuse.
      !decl.members.nodes.some(
        (member) =>
          (ts.isAccessor(member) ||
            (ts.isMethodDeclaration(member) && bodyReadsArguments(member))) &&
          ts.isPrivateIdentifier(member.name) &&
          ts
            .getModifiers(member)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword),
      );
    // GENERIC methods (own type parameters), instance and static: only
    // the SYNTAX is checked here — parameter/return types mention the
    // type parameters and cannot map yet; bodies lower per call-site
    // instantiation (collectGenericSignature's rule, member form). The
    // `member.cls` backlink fills after the ClassInfo assembles below.
    const genericMethods = new Map<string, GenericFnInfo>();
    const genericStatics = new Map<string, GenericFnInfo>();
    // Accepts generic METHODS and instance FIELDS initialized with a
    // generic arrow/function expression (`time = async <T>(...) => {...}`
    // — the field form of a generic method: no closure slot can hold a
    // generic function, so the member collects aside like a method and
    // calls dispatch statically per instantiation; the arrow's lexical
    // `this` IS the instance, exactly the method's param 0). ASYNC
    // members collect too: a generic async instance is an async
    // IrFunction like any other (lowerGenericInstance), calls enter
    // through the instance's own spawn wrapper, and no vtable slot is
    // ever involved — generic members always dispatch statically.
    // GENERATOR methods collect too, sync and async: a generic generator
    // instance is a generator IrFunction like a generic generator
    // function's, entered through its own spawn wrapper. A field holding a
    // generic generator function expression keeps its refusal.
    const collectGenericMember = (
      member: ts.MethodDeclaration | ts.PropertyDeclaration,
      isStatic: boolean,
    ): void => {
      const fnNode: ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression =
        ts.isPropertyDeclaration(member)
          ? (genericFieldFnNodeOf(member) as ts.ArrowFunction | ts.FunctionExpression)
          : member;
      if (!ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) {
        lowerer.unsupported("SC1090", member, "computed generic method names");
      }
      if (fnNode.asteriskToken && ts.isPropertyDeclaration(member))
        lowerer.unsupported("SC1071", member);
      const mName = (member.name as ts.Identifier | ts.PrivateIdentifier).text;
      const typeParams: ts.Symbol[] = [];
      for (const tp of fnNode.typeParameters!.nodes) {
        const sym = lowerer.checker.getSymbolAtLocation(tp.name);
        if (!sym) lowerer.unsupported("SC1090", member, "this method form");
        typeParams.push(sym);
      }
      for (const param of fnNode.parameters.nodes) {
        if (
          !ts.isIdentifier(param.name) &&
          !ts.isObjectBindingPattern(param.name) &&
          !ts.isArrayBindingPattern(param.name)
        ) {
          lowerer.unsupported("SC1031", param);
        }
      }
      (isStatic ? genericStatics : genericMethods).set(mName, {
        decl: fnNode,
        baseName: mName,
        qualifiedName: `%${className}.${isStatic ? "static:" : ""}${mName}`,
        typeParams,
        instances: new Map(),
      });
    };
    // A generic member whose FORM is refused stays a generic member of the
    // class (class-member-refusals.ts): it has no slot, so the class and
    // its dispatch rules are what they are with a compiled one, and every
    // demand for an instance of it reports the refusal
    // (internGenericInstance). A member with no plain name has no entry to
    // stay under and rejects the class as before.
    const collectGenericMemberOrRefuse = (
      member: ts.MethodDeclaration | ts.PropertyDeclaration,
      isStatic: boolean,
    ): void => {
      const mark = memberRefusalMark(lowerer);
      try {
        collectGenericMember(member, isStatic);
      } catch (e) {
        if (!(e instanceof PoisonError) || !confinesMemberRefusals) throw e;
        if (!ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) throw e;
        const mName = member.name.text;
        const refused = takeMemberRefusal(lowerer, mark, memberDisplay(mName));
        if (refused === null) throw e;
        (isStatic ? genericStatics : genericMethods).set(mName, {
          decl: ts.isPropertyDeclaration(member)
            ? (genericFieldFnNodeOf(member) as ts.ArrowFunction | ts.FunctionExpression)
            : member,
          baseName: mName,
          qualifiedName: `%${className}.${isStatic ? "static:" : ""}${mName}`,
          typeParams: [],
          instances: new Map(),
          refused,
        });
      }
    };
    // A class whose base class object carries a static property table must
    // put its OWN statics in one too: a dynamic read or call on the class
    // value resolves the property through that table, and JavaScript's
    // nearest declaration (a function-valued field overriding an inherited
    // symbol-keyed method, for one) only exists there. A class that carries
    // a `Symbol.hasInstance` hook has a class object too, so its other
    // statics must be there for reflection and dynamic access.
    const hasInstanceHooks = staticHasInstanceHookMembers(lowerer, decl);
    const inheritedTable = base !== null && hasRuntimeStatics(base);
    const tableStatics = checkedStatics || inheritedTable || hasInstanceHooks.length > 0;
    for (const member of decl.members.nodes) {
      if (
        (perEvaluationClass(decl) || tableStatics) &&
        // A MIXIN instantiation is one immortal class object per call
        // site, and its static members keep their native storage (the
        // call-statement position emits them — lower-mixins.ts). Only a
        // class value built per evaluation needs its statics in the
        // property table that evaluation builds.
        (isJsSourceFile(ts.getSourceFileOfNode(decl)) ||
          inheritedTable ||
          hasInstanceHooks.length > 0 ||
          (perEvaluationClass(decl) &&
            (mixin !== undefined ? ts.isMethodDeclaration(member) : true))) &&
        // A `declare` static member is erased at run time: it defines no
        // property on the class object, so the table may not carry one.
        !(
          ts.isPropertyDeclaration(member) &&
          ts
            .getModifiers(member)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
        ) &&
        (ts.isClassStaticBlockDeclaration(member) ||
          ts
            .getModifiers(member)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword))
      ) {
        // A private static of a declaration-level class keeps its native
        // storage (the %C.static:#m function, the %g.s.C.#x global): the
        // constructor object never carries a property for it, and every
        // access brand-checks its receiver (private-statics.ts). A field
        // also stays in runtimeStatics, so its initializer runs in source
        // order with the constructor's other initializers.
        const privateStatic =
          tableStatics &&
          !perEvaluationClass(decl) &&
          (member as { name?: ts.PropertyName }).name !== undefined &&
          ts.isPrivateIdentifier((member as { name: ts.PropertyName }).name);
        if (!privateStatic) {
          runtimeStatics.push(member);
          continue;
        }
        if (ts.isPropertyDeclaration(member)) runtimeStatics.push(member);
      }
      if (
        perEvaluationClass(decl) &&
        isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
        (ts.isMethodDeclaration(member) || ts.isAccessor(member)) &&
        member.body &&
        !ts.isPrivateIdentifier(member.name)
      ) {
        runtimePrototypeMembers.push(member);
        if (
          ts.isComputedPropertyName(member.name) &&
          classMemberNameOf(lowerer, member.name) === null
        )
          continue;
      }
      if (ts.isClassStaticBlockDeclaration(member)) {
        // Statics live on the FAMILY (JS has one class, one static
        // storage, however many instantiations exist) — instantiations
        // skip them.
        if (inst) continue;
        // A static block is declaration-time CODE — Node runs it when the
        // class statement evaluates, referenced or not — so it collects
        // for %init lowering (lowerStaticFieldInits) instead of fencing.
        // `this` inside the block is the class constructor value, the same
        // receiver a static field initializer's `this` names, so
        // lowerStaticFieldInits binds it and the block lowers over it.
        // `super` (a static block's home object is the class, so `super.x`
        // reads the base constructor) keeps its fence, with arrow functions
        // transparent (they inherit the block's `this`) and this-binding
        // function forms opaque (their `this` is their own).
        rejectStaticThis(
          lowerer,
          member.body,
          (keyword) =>
            `'${keyword}' in class static blocks (it names the class's base — reference the base class by name instead)`,
          false,
          true,
        );
        staticBlocks.push(member);
        continue;
      }
      const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
      if (modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) {
        // Statics live on the FAMILY (one storage location for every
        // instantiation — JS's one class); instantiations skip them and
        // reach them through the base chain (findStaticOn).
        if (inst) continue;
        // The class declares this name, whatever the member collects as
        // below. A `declare` field is erased: it declares nothing at run
        // time, and the name stays the base class's.
        {
          const name = (member as { name?: ts.PropertyName }).name;
          const declared =
            name !== undefined && !modifiers.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
              ? classMemberNameOf(lowerer, name)
              : null;
          if (declared !== null) declaredStatics.add(declared);
        }
        // The honest static subset: a field WITH an initializer is a
        // module global (mutable when not readonly) assigned once at
        // the class statement's position in module init and read as
        // `C.name` anywhere; a static METHOD is an ordinary module
        // function `%C.static:m`. No per-class runtime property table
        // exists, so the members that would need one — accessors, and
        // initializer-less fields (undefined until someone assigns
        // them) — keep the fence, each named at its use site.
        // #PRIVATE statics ride along under their spelled names
        // ('#count' → the module global %g.s.C.#count, '#make' → the
        // module function %C.static:#make): tsc confines every access
        // to the declaring class's body, and the resolution guard in
        // findStaticOn's callers keeps a SUBCLASS-named receiver
        // (`D.#s` — Node's brand TypeError) from resolving up the
        // chain. Class-VALUE receivers fence for privates (a classval
        // slot can hold a descendant at runtime, and only the declaring
        // class object carries the brand in JS).
        // A symbol-keyed static field (`static [kError] = true`) stores under
        // the same hidden `%symbol:` name an instance field of that key uses,
        // as a module global beside the named statics: the read through the
        // class value (`C[kError]`) resolves the key to that name.
        const staticSymbol =
          (ts.isPropertyDeclaration(member) ||
            ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member)) &&
          ts.isComputedPropertyName(member.name)
            ? (classSymbolKeyOf(lowerer, member.name.expression)?.fieldName ?? null)
            : null;
        if (
          ts.isPropertyDeclaration(member) &&
          (ts.isIdentifier(member.name) ||
            ts.isPrivateIdentifier(member.name) ||
            staticSymbol !== null) &&
          member.initializer &&
          member.postfixToken?.kind !== ts.SyntaxKind.QuestionToken
        ) {
          const initializerSymbol = ts.isIdentifier(member.initializer)
            ? lowerer.resolveValueSymbol(member.initializer)
            : null;
          // An alias of an enum that has no object is erased; member reads
          // fold through the checker. An enum whose object is built
          // (enum-objects.ts) is stored like any other value.
          if (
            initializerSymbol &&
            (initializerSymbol.flags & ts.SymbolFlags.Enum) !== 0 &&
            !lowerer.enumObjects.has(initializerSymbol)
          )
            continue;
          const typeSite: ts.Node = staticSymbol !== null ? member : member.name;
          let type: IrType =
            staticSymbol !== null
              ? (lowerer.mapTypeOf(lowerer.typeOf(member)) ?? DYN)
              : lowerer.irTypeOf(member.name);
          // A JSDoc-typed static field the program writes values outside
          // the annotation to holds them (analyzeJsWidenedFields), like an
          // instance field of the same class.
          const widened =
            ts.isIdentifier(member.name) && lowerer.jsFieldWidened(decl, member.name.text);
          if (widened) type = DYN;
          if (type.kind === "void") lowerer.badType(typeSite, lowerer.typeOf(typeSite));
          if (
            type.kind === "dyn" &&
            !lowerer.liftDynFieldPolicy &&
            !isJsSourceFile(ts.getSourceFileOfNode(member)) &&
            !lowerer.classFieldStoresDyn(lowerer.typeOf(member.name)) &&
            (member.type !== undefined ||
              (lowerer.typeOf(member.name).flags & ts.TypeFlags.Any) === 0)
          ) {
            lowerer.dynFieldPolicyFence(
              member.name,
              `${dynFieldTypeSpelling(lowerer, member.name)}-typed static fields`,
            );
          }
          const staticName =
            staticSymbol !== null ? staticSymbol : (member.name as ts.Identifier).text;
          staticFields.push({
            name: staticName,
            type,
            ...(widened ? { widened: true as const } : {}),
            initializer: member.initializer,
            globalId: `%g.s.${lowerer.classNamer(decl)}.${staticName}`,
            readonly: modifiers.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword),
            declaration: member,
          });
        }
        // Async statics collect like any static method: the module
        // function `%C.static:m` is an async IrFunction (fiber spawn
        // wrapper), no vtable in sight — statics never dispatch.
        if (
          ts.isMethodDeclaration(member) &&
          (ts.isIdentifier(member.name) ||
            ts.isPrivateIdentifier(member.name) ||
            staticSymbol !== null) &&
          member.body &&
          member.typeParameters === undefined
        ) {
          // A static method whose signature has no mapping is left out,
          // like a static accessor whose type has none (below): statics
          // never live on instances, so the class stays, and each use
          // reports the method's own refusal (checkRefusedStaticUse).
          const staticMethodName =
            staticSymbol !== null ? staticSymbol : (member.name as ts.Identifier).text;
          const staticMark = memberRefusalMark(lowerer);
          let staticSignature: ReturnType<Lowerer["lambdaSignature"]>;
          try {
            staticSignature = lowerer.lambdaSignature(member);
            if (
              member.asteriskToken !== undefined &&
              staticSignature.funcType.ret.kind !== "generator"
            ) {
              lowerer.badType(member.name, lowerer.typeOf(member.name));
            }
          } catch (e) {
            if (!(e instanceof PoisonError) || !confinesMemberRefusals) throw e;
            const refused = takeMemberRefusal(
              lowerer,
              staticMark,
              memberDisplay(
                staticSymbol === null ? staticMethodName : symbolFieldDisplayName(staticMethodName),
              ),
            );
            if (refused === null) throw e;
            refusedStatics.set(staticMethodName, refused);
            continue;
          }
          const { shapes, funcType: ft } = staticSignature;
          staticMethods.set(staticMethodName, { params: shapes, ret: ft.ret, member });
          if (
            ts.isIdentifier(member.name) &&
            implicitMonoFile(ts.getSourceFileOfNode(decl)) &&
            !perEvaluationClass(decl) &&
            inst === undefined &&
            decl.typeParameters === undefined
          ) {
            const implicit = implicitAnyParamSymbolsOf(lowerer, member, true);
            if (implicit)
              genericStatics.set(member.name.text, {
                decl: member,
                baseName: member.name.text,
                qualifiedName: `%${className}.static:${member.name.text}%implicit`,
                typeParams: [],
                instances: new Map(),
                implicitParams: implicit,
              });
          }
        }
        // A static ACCESSOR of a TypeScript class is a static method with
        // property syntax: `static get x()` collects as the static method
        // "get:x" and `static set x(v)` as "set:x", so each is an ordinary
        // module function (`%C.static:get:x`) that a read or a write of
        // `C.x` calls. An accessor whose type has no mapping is left out,
        // and its uses keep their refusal. JavaScript classes keep their
        // accessors in the constructor's property table (checkedStatics).
        if (
          (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
          (ts.isIdentifier(member.name) || staticSymbol !== null) &&
          member.body &&
          !isJsSourceFile(ts.getSourceFileOfNode(member))
        ) {
          const isGet = ts.isGetAccessorDeclaration(member);
          // A setter takes its parameter's type, which may differ from the
          // getter's (tsc 5.1+ admits unrelated annotated halves): a write
          // converts into it and a read answers the getter's type. A
          // computed symbol name reads its type from the accessor itself
          // (the name node's type is the key, not the member).
          const parameter = isGet ? undefined : member.parameters.nodes[0];
          const typeSite: ts.Node =
            staticSymbol !== null && parameter === undefined ? member : member.name;
          const type = lowerer.mapTypeOf(
            parameter ? lowerer.typeOf(parameter.name) : lowerer.typeOf(typeSite),
          );
          if (type && type.kind !== "void" && (isGet || member.parameters.nodes.length === 1)) {
            staticMethods.set(
              `${isGet ? "get" : "set"}:${staticSymbol ?? member.name.text}`,
              isGet
                ? { params: [], ret: type, member }
                : { params: [{ type, mode: "required" }], ret: VOID, member },
            );
          }
        }
        // GENERIC static methods monomorphize like top-level generic
        // functions (`%C.static:m%n`), async ones included — a generic
        // async instance is an async module function entered through its
        // own spawn wrapper (the async-static precedent above, per
        // instantiation).
        if (
          ts.isMethodDeclaration(member) &&
          (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
          member.body &&
          member.typeParameters !== undefined
        ) {
          collectGenericMemberOrRefuse(member, true);
        }
        // Statics that don't qualify for the module-global/module-
        // function treatment (accessors, initializer-less fields,
        // async/generic methods) never live on instances, so they must
        // not poison the class either — constructions and instance
        // members stay compilable, and each USE of an unsupported
        // static fences at its own site.
        continue;
      }
      // INSTANCE members of a generic class collect per instantiation
      // (`inst` set, the type-parameter bindings threaded through every
      // mapType) — the family declares none.
      if (familyMode) continue;
      // 7's ClassElement base carries no `name`; read it structurally
      // (every named member kind stores a PropertyName there).
      const memberName = (member as { name?: ts.PropertyName }).name;
      if (errorRooted && memberName && classMemberNameOf(lowerer, memberName) === "cause") {
        if (
          ts.isPropertyDeclaration(member) &&
          !member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
        ) {
          // A TypeScript redeclaration is the JavaScript field: Node
          // defines the Error's own `cause` (undefined without an
          // initializer) after super() returns. `declare` and `abstract`
          // declarations are erased and define nothing. Every `.cause`
          // read of an Error-rooted class is the checked-dynamic property
          // (fieldTarget's errorCause container), so only types that read
          // back unchanged from it are accepted.
          if (!isJsSourceFile(ts.getSourceFileOfNode(member))) {
            if (
              modifiers?.some(
                (m) =>
                  m.kind === ts.SyntaxKind.DeclareKeyword ||
                  m.kind === ts.SyntaxKind.AbstractKeyword,
              )
            )
              continue;
            if (!lowerer.classFieldStoresDyn(lowerer.typeOf(member.name)))
              lowerer.unsupported(
                "SC1090",
                memberName,
                "redeclaring Error.cause with a type other than 'unknown' or 'object' (declare it 'cause?: unknown' and narrow at the read)",
              );
          }
          fieldOrder.push({
            name: "cause",
            type: DYN,
            initializer: member.initializer,
            ...(member.initializer ? {} : { undefinedInitializer: locOf(member) }),
            redeclared: true,
            errorCause: true,
          });
          continue;
        }
        lowerer.unsupported("SC1090", memberName, "Error.cause accessors");
      }
      // #PRIVATE members compile: their names ('#m') are unspellable by
      // any public identifier, so they ride the ordinary fields/methods
      // maps collision-free — with the base-chain walks doubling as
      // LEXICAL resolution because a subclass re-declaring an inherited
      // private NAME is fenced here (JS would give the two classes
      // DISTINCT private slots under one spelling; one name, one slot is
      // the static story — rename one). tsc guarantees every access site
      // sits inside the declaring class's body, and privates never
      // enter vtables (no redeclaration below ⇒ overrideBelow is false
      // ⇒ every call devirtualizes), which is exactly JS's semantics:
      // lexically bound, no dynamic dispatch, a subclass cannot
      // override.
      if (memberName && ts.isPrivateIdentifier(memberName)) {
        const pname = memberName.text;
        if (
          base !== null &&
          (base.fields.has(pname) ||
            lowerer.findMethodOn(base, pname) !== null ||
            lowerer.findMethodOn(base, `get:${pname}`) !== null ||
            lowerer.findMethodOn(base, `set:${pname}`) !== null ||
            findGenericMethodOn(lowerer, base, pname) !== null)
        ) {
          lowerer.unsupported(
            "SC1090",
            memberName,
            `redeclaring the private name '${pname}' of a base class (JS gives each class its own distinct '${pname}' slot; these layouts have one slot per name — rename one)`,
          );
        }
      }
      // The EventEmitter API surface is runtime-provided: a subclass
      // member with one of its names would shadow behavior the runtime
      // dispatches internally (meta events, once removal), so the
      // override is fenced instead of compiling to split behavior — with
      // two exceptions: `on` on a plain (non-stream) emitter-rooted class
      // compiles as an ordinary method whose `super.on` registers through
      // the emitter spoke, and `emit` in the forwarding shape
      // monomorphizes per event name (lower-event-emitter.ts). Stream-rooted
      // classes keep the fence for both: the runtime stream machinery emits
      // 'data'/'end'/... and adds listeners internally, which could never
      // route through an override.
      if (
        memberName &&
        ts.isIdentifier(memberName) &&
        EMITTER_API_MEMBERS.has(memberName.text) &&
        (() => {
          for (let c = base; c; c = c.base) if (c.builtinEmitter) return true;
          return false;
        })()
      ) {
        const streamRooted = (() => {
          for (let c = base; c; c = c.base) if (c.builtinStream !== undefined) return true;
          return false;
        })();
        // `on` is an ordinary overridable method on a plain emitter: calls
        // through the subclass dispatch to the override, and its
        // `super.on(...)` lowers through the emitter spoke as the runtime
        // registration (lower-event-emitter.ts's any-name path). The rest of
        // the surface keeps the fence: the runtime fires the meta events,
        // removes once wrappers and dispatches streams internally, past an
        // override.
        const instanceMethodOn =
          memberName.text === "on" &&
          !streamRooted &&
          !inst &&
          !mixin &&
          ts.isMethodDeclaration(member) &&
          !member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
        if (instanceMethodOn && (member as ts.MethodDeclaration).typeParameters !== undefined) {
          lowerer.unsupported(
            "SC1090",
            memberName,
            "a generic 'on' override has no lowering (declare on(event: string, listener): this without type parameters)",
          );
        }
        const overridableOn = instanceMethodOn;
        if (!overridableOn) {
          if (
            memberName.text === "emit" &&
            !streamRooted &&
            !inst &&
            !mixin &&
            ts.isMethodDeclaration(member) &&
            !member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
          ) {
            const reason = emitOverrideShapeReason(lowerer, member);
            if (reason === null) {
              const eventSym = lowerer.checker.getSymbolAtLocation(
                member.parameters.nodes[0]!.name,
              );
              const restSym = lowerer.checker.getSymbolAtLocation(member.parameters.nodes[1]!.name);
              if (eventSym && restSym) {
                emitOverride = { decl: member, eventSym, restSym };
                continue;
              }
            }
            lowerer.unsupported(
              "SC1090",
              memberName,
              `overriding EventEmitter's 'emit' outside the forwarding shape (${reason ?? "its parameters do not resolve statically"}; the compiled form is \`emit(event: string, ...args: unknown[]): boolean\`)`,
            );
          }
          lowerer.unsupported(
            "SC1090",
            memberName,
            `overriding the EventEmitter member '${memberName.text}' (the runtime owns the emitter surface)`,
          );
        }
      }
      // The inherited EventTarget/Event members read the engine's own
      // state: dispatch never calls a subclass override, and the engine
      // never reads an own field that shadows an accessor (`type`).
      if (
        memberName &&
        ts.isIdentifier(memberName) &&
        !(ts.getCombinedModifierFlags(member as ts.Declaration) & ts.ModifierFlags.Static) &&
        eventTargetApiMembers(base)?.has(memberName.text)
      ) {
        lowerer.unsupported(
          "SC1090",
          memberName,
          `overriding the ${eventTargetRootOf(base) === "target" ? "EventTarget" : "Event"} member '${memberName.text}' (the runtime owns the inherited surface)`,
        );
      }
      // The stream surface is likewise runtime-provided on stream-rooted
      // subclasses: API members (push/read/write/...) and the property
      // family (readableEnded/destroyed/...) dispatch into the runtime
      // state, so an override or shadowing field would split-brain.
      // Underscore methods are the SUPPORTED override form — but only
      // the ones the class's own base consumes (a `_read` on a
      // Transform, or `_writev` on a Readable, would be consumed by Node
      // machinery that has no lowering here).
      if (memberName && ts.isIdentifier(memberName)) {
        const streamBase = (() => {
          for (let c = base; c; c = c.base) if (c.builtinStream) return c;
          return null;
        })();
        if (streamBase) {
          const name = memberName.text;
          if (STREAM_API_MEMBERS.has(name) || STREAM_PROP_MEMBERS.has(name)) {
            lowerer.unsupported(
              "SC1090",
              memberName,
              `overriding the stream member '${name}' (the runtime owns the stream surface)`,
            );
          }
          if (name === "_writev" && !streamExtraCallbacks(streamBase.def.name).includes("writev")) {
            lowerer.unsupported(
              "SC1090",
              memberName,
              `declaring '_writev' on a ${streamBase.def.name.slice(1)} subclass (a Readable has no writable side)`,
            );
          }
          const accepted = streamCtorShape(streamBase.def.name).accepted;
          for (const [option, methodName] of UNDERSCORE_METHODS) {
            if (name === methodName && !accepted.includes(option)) {
              lowerer.unsupported(
                "SC1090",
                memberName,
                `declaring '${name}' on a ${streamBase.def.name.slice(1)} subclass (its constructor consumes ${accepted.map((a) => `'${UNDERSCORE_METHODS.get(a)}'`).join("/")})`,
              );
            }
          }
          // A completion callback declared with the broad `Function` type
          // (`cb: Function`) takes the checked-dynamic callable the runtime
          // passes implicitly typed callbacks; calls through it are
          // dynamic calls of that callable.
          const callbackIndex = STREAM_COMPLETION_CALLBACK_INDEX.get(name);
          const callbackParam =
            ts.isMethodDeclaration(member) && callbackIndex !== undefined
              ? member.parameters.nodes[callbackIndex]
              : undefined;
          if (
            callbackParam !== undefined &&
            ts.isIdentifier(callbackParam.name) &&
            !callbackParam.dotDotDotToken &&
            !callbackParam.questionToken &&
            !callbackParam.initializer &&
            lowerer.checker.typeToString(lowerer.typeOf(callbackParam.name)) === "Function"
          )
            lowerer.checkedCallbackParams.add(callbackParam);
        }
      }
      if (ts.isPropertyDeclaration(member)) {
        // An ABSTRACT property declaration is erased at runtime — Node
        // defines NO field for it (verified: `abstract p: number` in the
        // base leaves the concrete subclass's own `p = 3` as the only
        // property, at the SUBCLASS's position in inspect order). So it
        // contributes nothing to the layout; the concrete subclass's
        // declaration is an ordinary OWN field (tsc guarantees every
        // instantiable subclass declares it and, under
        // strictPropertyInitialization, initializes it). Reads through
        // ABSTRACT-typed receivers resolve the concrete instance's
        // property through checked class dispatch.
        if (modifiers?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) continue;
        // A DECLARE field is erased the same way: JavaScript emits no field
        // for it (verified: `declare p: number` leaves the instance without
        // an own property, so `'p' in instance` is false and an unassigned
        // read is undefined), so it contributes nothing to the layout. Its
        // type still answers the checker; a value under that name can only
        // come from elsewhere (a base class, a decorator, an assignment
        // through an untyped view or the constructor), so a read asks the
        // instance rather than a slot (erasedFields, property-access.ts).
        if (modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
          if (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name))
            erasedFields.add(member.name.text);
          else if (ts.isNumericLiteral(member.name))
            erasedFields.add(String(Number(member.name.text)));
          continue;
        }
        if (modifiers?.some((m) => m.kind === ts.SyntaxKind.AccessorKeyword)) {
          // `accessor x = 1` desugars (in JS) to a private slot plus a
          // get/set pair — declare the field and accessors explicitly.
          lowerer.unsupported("SC1090", member, "auto-accessor fields ('accessor x')");
        }
        if (
          ts.isComputedPropertyName(member.name) ||
          ts.isStringLiteralLike(member.name) ||
          ts.isNumericLiteral(member.name)
        ) {
          const symbolKey = ts.isComputedPropertyName(member.name)
            ? classSymbolKeyOf(lowerer, member.name.expression)
            : null;
          const stringKey = ts.isComputedPropertyName(member.name)
            ? lowerer.foldedStringKeyOf(member.name.expression)
            : ts.isNumericLiteral(member.name)
              ? String(Number(member.name.text))
              : member.name.text;
          const fieldName = symbolKey?.fieldName ?? stringKey;
          // A TypeScript field without an initializer takes its declared
          // type and the identifier fields' definite-assignment rule (an
          // unconditional `this[key] = ...` at the constructor's top
          // level), checked with the unguarded fields below.
          const declaredOnly =
            !member.initializer && !isJsSourceFile(ts.getSourceFileOfNode(member)) && !!member.type;
          if (
            fieldName === null ||
            (!member.initializer &&
              !isJsSourceFile(ts.getSourceFileOfNode(member)) &&
              !declaredOnly)
          ) {
            lowerer.unsupported(
              "SC1090",
              member,
              "computed class fields without an initializer and a stable string, number, or module-level literal Symbol()/Symbol.for() key",
            );
          }
          const declared = lowerer.typeOf(member);
          const inferred =
            member.type || !member.initializer
              ? declared
              : lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(member.initializer));
          const mapped =
            member.initializer || declaredOnly
              ? (lowerer.mapTypeOf(inferred) ?? dynFallbackType(lowerer, member, inferred))
              : DYN;
          let type =
            mapped?.kind === "record" &&
            isJsSourceFile(ts.getSourceFileOfNode(member)) &&
            !member.type
              ? DYN
              : mapped
                ? jsOpenObjectType(member, mapped, lowerer.shapes, lowerer.unions)
                : null;
          if (
            !type ||
            type.kind === "void" ||
            (type.kind === "dyn" &&
              !isJsSourceFile(ts.getSourceFileOfNode(member)) &&
              !lowerer.classFieldStoresDyn(inferred))
          )
            lowerer.badType(member, inferred);
          if (isJsSourceFile(ts.getSourceFileOfNode(member))) {
            type = inheritedJsFieldType(lowerer, decl, fieldName, type);
            if (base?.fields.get(fieldName)?.kind === "dyn") type = DYN;
            if (base && !fields.has(fieldName) && lowerer.dynConvertible(type)) type = DYN;
          }
          const undefinedInitializer =
            !member.initializer && (!declaredOnly || type.kind === "dyn")
              ? locOf(member)
              : undefined;
          if (
            declaredOnly &&
            type.kind !== "dyn" &&
            !(
              type.kind === "union" &&
              lowerer.unions.get(type.unionId)?.arms.some((a) => a.kind === "undefinedT")
            )
          ) {
            unguardedFields.push({
              node: member.name,
              name: fieldName,
              why: `initializer-less computed fields not assigned at the constructor's top level (nothing guarantees '${symbolKey ? symbolFieldDisplayName(fieldName) : fieldName}' is assigned before a read — assign it unconditionally at the top of the constructor, give it an initializer, or include undefined in its type)`,
            });
          }
          const previous = fields.get(fieldName);
          if (previous) {
            if (symbolKey && !symbolFields.has(symbolKey.identity)) {
              lowerer.unsupported(
                "SC1090",
                member.name,
                `distinct keys sharing the printable name '${symbolFieldDisplayName(fieldName)}' in one class`,
              );
            }
            if (!typeEquals(previous, type)) {
              lowerer.unsupported(
                "SC1090",
                member.name,
                "redeclaring computed fields at a different type",
              );
            }
            fieldOrder.push({
              name: fieldName,
              type,
              initializer: member.initializer,
              ...(undefinedInitializer ? { undefinedInitializer } : {}),
              redeclared: true,
            });
          } else {
            fields.set(fieldName, type);
            fieldOrder.push({
              name: fieldName,
              type,
              initializer: member.initializer,
              ...(undefinedInitializer ? { undefinedInitializer } : {}),
            });
          }
          if (symbolKey) symbolFields.set(symbolKey.identity, fieldName);
          continue;
        }
        // #private fields ride the ordinary field machinery — the '#'
        // name is unspellable publicly, so the slot never collides, and
        // enumeration surfaces (inspect) exclude it like Node.
        if (!ts.isIdentifier(member.name) && !ts.isPrivateIdentifier(member.name)) {
          lowerer.unsupported("SC1090", member, "computed field names");
        }
        // A field initialized with a GENERIC arrow/function expression
        // (`time = async <T>(label, fn) => {...}` — the Output.time
        // idiom): a generic MEMBER, not a field. No closure slot can
        // hold a generic function (the record-shape exclusion rule), so
        // the member collects like a generic method — no field slot,
        // static per-instantiation dispatch, `this` as param 0 (the
        // arrow's lexical `this` IS the instance). Reads of the field as
        // a VALUE and writes to it fence at their sites — there is no
        // slot — which enforces never-reassigned by construction.
        // Guarded on the member TYPE still carrying its type parameters:
        // an annotation that pins a concrete signature makes an ordinary
        // closure field, which the normal path below owns.
        if (
          genericFieldFnNodeOf(member) !== null &&
          isGenericCallableMemberType(lowerer.typeOf(member.name), lowerer.checker)
        ) {
          if (fields.has(member.name.text)) {
            lowerer.unsupported("SC1090", member.name, "redeclaring inherited fields");
          }
          if (lowerer.findMethodOn(base, member.name.text)) {
            lowerer.unsupported("SC1090", member.name, "fields shadowing inherited methods");
          }
          if (findGenericMethodOn(lowerer, base, member.name.text)) {
            lowerer.unsupported(
              "SC1090",
              member.name,
              `redeclaring the inherited generic member '${member.name.text}' (generic members dispatch statically, so the base's call sites could never reach this redeclaration)`,
            );
          }
          collectGenericMemberOrRefuse(member, false);
          continue;
        }
        // Non-generic fields shadowing an inherited GENERIC member split
        // the two dispatch worlds (static per-instantiation calls would
        // never see the field's value) — the method-vs-generic mixing
        // fence, field form.
        if (findGenericMethodOn(lowerer, base, member.name.text)) {
          lowerer.unsupported(
            "SC1090",
            member.name,
            `fields shadowing the inherited generic member '${member.name.text}' (generic members dispatch statically and would never reach this field's value)`,
          );
        }
        // OPTIONAL fields (`a?: string`) are the record-field precedent
        // applied to class shapes: the checker already types the slot
        // `string | undefined`, the allocation writes the interned
        // undefined arm (undefFieldInitLineC — Node defines the property
        // as undefined on construction, verified), and reads/writes ride
        // the ordinary undefined-armed union machinery.
        let type = lowerer.irTypeOf(member.name);
        if (isJsSourceFile(ts.getSourceFileOfNode(member)) && !member.initializer) {
          const constructor = decl.members.nodes.find(
            (part): part is ts.ConstructorDeclaration =>
              ts.isConstructorDeclaration(part) && !!part.body,
          );
          for (const statement of constructor?.body?.statements?.nodes ?? []) {
            if (
              !ts.isExpressionStatement(statement) ||
              !ts.isBinaryExpression(statement.expression) ||
              statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
            )
              continue;
            const left = statement.expression.left;
            if (
              !ts.isPropertyAccessExpression(left) ||
              left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
              left.name.text !== member.name.text
            )
              continue;
            type =
              statement.expression.right.kind === ts.SyntaxKind.NullKeyword
                ? DYN
                : jsFieldInitializerType(lowerer, type, statement.expression.right);
          }
        }
        // Unannotated JavaScript callback slots retain the original
        // callable and its receiver instead of adapting its signature.
        if (
          isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          !member.type &&
          !/@type\b/.test(
            ts.getSourceFileOfNode(member).text.slice(member.pos, ts.tokenStartOfNode(member)),
          ) &&
          (type.kind === "func" || type.kind === "record") &&
          lowerer.dynConvertible(type)
        )
          type = DYN;
        // JS permits reads before a constructor's first assignment even
        // when its inferred field type omits undefined.
        if (
          isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          !member.initializer &&
          type.kind !== "dyn"
        ) {
          type = lowerer.withUndefinedArmOf(type) ?? DYN;
        }
        if (isJsSourceFile(ts.getSourceFileOfNode(member))) {
          type = inheritedJsFieldType(lowerer, decl, member.name.text, type);
          if (base?.fields.get(member.name.text)?.kind === "dyn") type = DYN;
          if (base && !fields.has(member.name.text) && lowerer.dynConvertible(type)) type = DYN;
          // A JSDoc-typed field the program writes values outside the
          // annotation to holds them (analyzeJsWidenedFields), exactly like
          // an unannotated one.
          if (ts.isIdentifier(member.name) && lowerer.jsFieldWidened(decl, member.name.text))
            type = DYN;
        }
        if (type.kind === "void") lowerer.badType(member.name, lowerer.typeOf(member.name));
        // Bundled JS declares fields without annotations before assigning
        // them in the constructor. Use the same native checked-dynamic
        // storage as implicit constructor-assigned JS fields. In
        // TypeScript the refusal is a policy fence that a flush retry lifts
        // (Lowerer.liftDynFieldPolicy).
        if (
          type.kind === "dyn" &&
          !lowerer.liftDynFieldPolicy &&
          !isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          !lowerer.classFieldStoresDyn(lowerer.typeOf(member.name))
        ) {
          lowerer.dynFieldPolicyFence(
            member.name,
            `${dynFieldTypeSpelling(lowerer, member.name)}-typed class fields`,
          );
        }
        // A JavaScript class field without an initializer is [[Define]]d as
        // `undefined` at its declaration position, before the constructor
        // body runs. The widened type (`T | undefined`, or the checked-
        // dynamic type) stores that value; the field-order statement below
        // records the own property at the same position Node defines it.
        const undefinedInitializer =
          isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          !member.initializer &&
          (type.kind === "dyn" ||
            (type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0))
            ? locOf(member)
            : type.kind === "dyn" && !member.initializer
              ? locOf(member)
              : undefined;
        if (fields.has(member.name.text)) {
          // REDECLARING an inherited field: Node [[Define]]s the OWN
          // property again when THIS class's field initializers run
          // (after super()), so the base slot simply takes the new
          // value at that position — a slot-type-exact redeclare WITH
          // an initializer lowers as an assignment into the inherited
          // slot, no new slot, no layout change (the `class
          // ConfigError extends Error { name = "ConfigError" }`; the
          // builtin Error prefix included — reads, toString, and throw
          // reports all answer the overwritten name like Node). A bare
          // JS dyn redeclaration resets the existing slot to undefined.
          // Other bare or type-changing redeclarations keep the fence.
          const baseType = fields.get(member.name.text)!;
          // A JavaScript bare redeclaration defines `undefined` at this
          // class's field position over a base slot that may already hold a
          // value; the slot was widened with it before collection.
          const jsBareRedeclare =
            isJsSourceFile(ts.getSourceFileOfNode(member)) &&
            !member.initializer &&
            !ts.isPrivateIdentifier(member.name);
          if (
            jsBareRedeclare &&
            (baseType.kind === "dyn" ||
              (baseType.kind === "union" && lowerer.armTag(baseType.unionId, UNDEFINED_T) >= 0))
          )
            type = baseType;
          if (
            (member.initializer || type.kind === "dyn" || jsBareRedeclare) &&
            typeEquals(type, baseType)
          ) {
            fieldOrder.push({
              name: member.name.text,
              type,
              initializer: member.initializer,
              ...(undefinedInitializer ? { undefinedInitializer } : {}),
              redeclared: true,
            });
            continue;
          }
          lowerer.unsupported(
            "SC1090",
            member.name,
            member.initializer
              ? "redeclaring inherited fields at a different type"
              : "redeclaring inherited fields without an initializer (Node resets the field to undefined)",
          );
        }
        if (lowerer.findMethodOn(base, member.name.text)) {
          lowerer.unsupported("SC1090", member.name, "fields shadowing inherited methods");
        }
        // A JavaScript field over an inherited accessor has its own
        // lowering; in TypeScript it is a suppressed error.
        if (
          !isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          redeclaresInheritedMember(lowerer, base, member.name.text, true)
        ) {
          lowerer.unsupported("SC1090", member.name, "fields shadowing inherited accessors");
        }
        // Initializer-less fields whose type ADMITS undefined start as
        // JS's undefined (the allocation writes the interned undefined
        // arm — see the backend's undefFieldInitLineC), exactly Node's
        // fresh-instance read. A field whose type CANNOT hold undefined
        // has no honest pre-assignment value in these monomorphic
        // layouts — zeroed memory would read as garbage (0, NULL) where
        // Node reads undefined — so it needs a definite-assignment
        // guarantee. tsc's strictPropertyInitialization is that
        // guarantee; where the program waives it — a `x!: T` assertion,
        // or a project tsconfig with the option off (scriptc adopts the
        // project's strictness knobs) — the field goes on the deferred
        // list checked against the constructor after the member loop
        // (the constructor may be declared later in the class body).
        const admitsUndefined =
          (type.kind === "union" &&
            (lowerer.unions.get(type.unionId)?.arms.some((a) => a.kind === "undefinedT") ??
              false)) ||
          type.kind === "dyn";
        if (!member.initializer && !admitsUndefined) {
          const opts = lowerer.program.getCompilerOptions();
          const spi = opts.strictPropertyInitialization ?? opts.strict ?? false;
          if (member.postfixToken?.kind === ts.SyntaxKind.ExclamationToken) {
            unguardedFields.push({
              node: member.name,
              name: member.name.text,
              why: `definite assignment assertions on fields not assigned at the constructor's top level ('${member.name.text}!' defers the first assignment past construction — the field would hold garbage, not undefined, until it runs; assign it in the constructor or include undefined in its type)`,
            });
          } else if (!spi) {
            unguardedFields.push({
              node: member.name,
              name: member.name.text,
              why: `initializer-less fields not assigned at the constructor's top level when strictPropertyInitialization is off (nothing guarantees '${member.name.text}' is assigned before a read — enable the option, assign it unconditionally at the top of the constructor, or include undefined in its type)`,
            });
          }
        }
        fields.set(member.name.text, type);
        fieldOrder.push({
          name: member.name.text,
          type,
          initializer: member.initializer,
          ...(undefinedInitializer ? { undefinedInitializer } : {}),
        });
      } else if (ts.isConstructorDeclaration(member)) {
        // A body-less constructor is an OVERLOAD SIGNATURE: type-world,
        // lowers to nothing — tsc resolved each `new` against the
        // signatures, and construction flows through the implementation's
        // ABI (its parameter types are supersets by the
        // overload-compatibility rules).
        if (!member.body) continue;
        if (ctor) lowerer.unsupported("SC1090", member, "constructor overloads");
        // PARAMETER PROPERTIES (`constructor(public x: number)`): pure
        // sugar — the parameter declares a field and assigns it from the
        // parameter's value. Visibility (public/private/protected) and
        // readonly/override are type-world; the field is an ordinary
        // property at runtime. The field's type is the parameter's BODY
        // type (paramShape's contract: the plain T of a defaulted
        // `public x = e`, the `T | undefined` union of `public x?: T`) —
        // exactly what the ctor's body local carries, so the synthesized
        // assignment is slot-exact. Layout/inspect position and
        // assignment order are Node's, probed exactly: the fields define
        // FIRST (before every declared field, as undefined), and the
        // assignments run after super() and the field initializers, in
        // parameter order (see paramPropInitStmts).
        for (const p of member.parameters.nodes) {
          const isParamProp = p.modifiers?.nodes.some(
            (m) =>
              m.kind === ts.SyntaxKind.PublicKeyword ||
              m.kind === ts.SyntaxKind.PrivateKeyword ||
              m.kind === ts.SyntaxKind.ProtectedKeyword ||
              m.kind === ts.SyntaxKind.ReadonlyKeyword ||
              m.kind === ts.SyntaxKind.OverrideKeyword,
          );
          if (!isParamProp) {
            // Non-keyword modifiers (parameter decorators) are rejected
            // by tsc under standard decorators; under
            // `experimentalDecorators` they are legal and belong to the
            // decoration event (legacyCtorParameters), not to the fields.
            if (p.modifiers?.nodes.some((m) => m.kind !== ts.SyntaxKind.Decorator) === true)
              lowerer.unsupported("SC1090", p, "this parameter form");
            continue;
          }
          // tsc rejects binding patterns (TS1187) and rest params
          // (TS1317) as parameter properties; defensive.
          if (!ts.isIdentifier(p.name) || p.dotDotDotToken) {
            lowerer.unsupported("SC1090", p, "this parameter property form");
          }
          const name = (p.name as ts.Identifier).text;
          if (errorRooted && name === "cause") {
            lowerer.unsupported(
              "SC1090",
              p.name,
              "redeclaring Error.cause as a parameter property (declare 'cause?: unknown' and assign it in the constructor)",
            );
          }
          const shape = lowerer.paramShape(p);
          const type = shape.bodyType ?? shape.type;
          if (type.kind === "void") lowerer.badType(p.name, lowerer.typeOf(p.name));
          // The class-field dyn rule verbatim (KEEP NARROW).
          if (
            type.kind === "dyn" &&
            !lowerer.liftDynFieldPolicy &&
            !lowerer.classFieldStoresDyn(lowerer.typeOf(p))
          ) {
            lowerer.dynFieldPolicyFence(
              p.name,
              `${dynFieldTypeSpelling(lowerer, p)}-typed class fields`,
            );
          }
          // `override x` (and any same-named inherited member) would
          // redeclare a base slot — the declared-field rule verbatim.
          if (fields.has(name)) {
            lowerer.unsupported("SC1090", p.name, "redeclaring inherited fields");
          }
          if (lowerer.findMethodOn(base, name)) {
            lowerer.unsupported("SC1090", p.name, "fields shadowing inherited methods");
          }
          if (redeclaresInheritedMember(lowerer, base, name, true)) {
            lowerer.unsupported("SC1090", p.name, "fields shadowing inherited accessors");
          }
          paramProps.push({ name, type, param: p });
        }
        ctor = member;
      } else if (ts.isMethodDeclaration(member)) {
        const mName = classMemberNameOf(lowerer, member.name);
        if (mName === null) lowerer.unsupported("SC1090", member, "computed method names");
        if (ts.isComputedPropertyName(member.name)) {
          const key = classSymbolKeyOf(lowerer, member.name.expression);
          if (key) {
            if (
              [...symbolMethods, ...symbolFields].some(
                ([identity, name]) => name === mName && identity !== key.identity,
              )
            ) {
              lowerer.unsupported(
                "SC1090",
                member.name,
                `distinct symbol keys sharing the printable name '${symbolFieldDisplayName(mName)}' in one class`,
              );
            }
            symbolMethods.set(key.identity, mName);
          }
        }
        // Generator calls use their spawn wrapper. Public methods are
        // direct calls only when no subclass overrides the method;
        // override chains involving generators fence below.
        // An ABSTRACT method is a signature with no body — type-world,
        // except that it declares the vtable slot: calls through
        // base-typed receivers are ordinary virtual dispatch, and tsc
        // guarantees every instantiable subclass implements it (so a
        // dispatch can never land on the empty declaration). It enters
        // `methods` (marked abstract) for slot declaration and the
        // override-exactness rule; no module function ever exists.
        if (ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) {
          // A GENERIC abstract method has no body to monomorphize —
          // per-call-site instantiation needs a nearest declarer WITH a
          // body, which an abstract declaration never has.
          if (member.typeParameters !== undefined) {
            lowerer.unsupported(
              "SC1090",
              member,
              "abstract generic methods (generic methods monomorphize from the nearest declaration's body, and an abstract declaration has none)",
            );
          }
          const { shapes, ret } = abstractMemberSignature(lowerer, member);
          if (fields.has(mName)) {
            lowerer.unsupported("SC1090", member.name, "methods shadowing inherited fields");
          }
          if (findGenericMethodOn(lowerer, base, mName)) {
            lowerer.unsupported(
              "SC1090",
              member.name,
              `overriding the inherited generic method '${mName}' with a non-generic method (generic methods dispatch statically and would never reach this override)`,
            );
          }
          const overridden = lowerer.findMethodOn(base, mName);
          if (
            overridden &&
            (overridden.sig.params.length !== shapes.length ||
              !overridden.sig.params.every((p, i) => typeEquals(p.type, shapes[i]!.type)) ||
              !typeEquals(
                overridden.sig.ret,
                overrideReturnAbi(lowerer, ret, overridden.sig.ret, className, base),
              ))
          ) {
            lowerer.unsupported(
              "SC1090",
              member.name,
              "overriding a method with a different signature (parameter types must match the base declaration exactly; returns may narrow to a subclass)",
            );
          }
          const unionReturn =
            overridden?.sig.ret.kind === "union" && !typeEquals(ret, overridden.sig.ret);
          if (unionReturn) lowerer.unionReturnOverrides.add(member);
          methods.set(mName, {
            params: shapes,
            ret: unionReturn ? overridden.sig.ret : ret,
            abstract: true,
          });
          continue;
        }
        // A body-less method is an OVERLOAD SIGNATURE (abstract methods
        // collected above): type-world, exactly the constructor story.
        if (!member.body) continue;
        // GENERIC methods (own type parameters): collected aside — never
        // in `methods` (no single ABI signature, no vtable slot); bodies
        // lower per call-site instantiation as `%C.m%n`. Mixing generic
        // and non-generic declarations of one name across the hierarchy
        // fences (the two dispatch worlds — static per-instantiation
        // calls vs vtable slots — cannot see each other's overrides).
        if (member.typeParameters !== undefined) {
          if (fields.has(mName)) {
            lowerer.unsupported("SC1090", member.name, "methods shadowing inherited fields");
          }
          if (redeclaresInheritedMember(lowerer, base, mName, true)) {
            lowerer.unsupported("SC1090", member.name, "methods shadowing inherited accessors");
          }
          if (lowerer.findMethodOn(base, mName)) {
            lowerer.unsupported(
              "SC1090",
              member.name,
              `overriding the inherited method '${mName}' with a generic method (generic methods dispatch statically, so the base's vtable slot could never reach this override)`,
            );
          }
          collectGenericMemberOrRefuse(member, false);
          continue;
        }
        // Async methods collect with the same direct-call spawn wrapper
        // for JavaScript and TypeScript classes. Override chains remain
        // fenced below because vtable slots cannot enter that wrapper.
        // IMPLICIT-ANY monomorphization (npm-static JS): a method whose
        // signature carries bindable untyped params collects like a
        // GENERIC method — into genericMethods, no vtable slot, one
        // instance per call-site type tuple (the untyped params ARE the
        // type parameters; see generic-functions.ts). DECLINES
        // (falls through to the normal all-dyn ABI) wherever the two
        // dispatch worlds could meet: an inherited declaration of the
        // name (the override stays on the vtable), a shadowed field, or
        // a generic-class instantiation's member.
        if (
          implicitMonoFile(ts.getSourceFileOfNode(decl)) &&
          !perEvaluationClass(decl) &&
          ts.isIdentifier(member.name) &&
          !lowerer.virtualJsMethods.has(member) &&
          !lowerer.checkedJsOverrideMethods.has(member) &&
          !lowerer.prototypeMethodAccesses.has(member.name.text) &&
          inst === undefined &&
          decl.typeParameters === undefined &&
          // An emitter `on` override is an ordinary method the spoke leaves
          // to the class: implicit-any monomorphization would keep it off the
          // vtable, so direct subclass calls would bypass it.
          !(member.name.text === "on" && emitterRooted(lowerer, base)) &&
          !fields.has(member.name.text) &&
          !lowerer.findMethodOn(base, member.name.text) &&
          !findGenericMethodOn(lowerer, base, member.name.text)
        ) {
          const implicit = implicitAnyParamSymbolsOf(lowerer, member, true);
          if (implicit) {
            genericMethods.set(member.name.text, {
              decl: member,
              baseName: member.name.text,
              qualifiedName: `%${className}.${member.name.text}`,
              typeParams: [],
              instances: new Map(),
              implicitParams: implicit,
            });
            continue;
          }
        }
        // A signature with no mapping refuses the METHOD, not the class
        // (class-member-refusals.ts): a method is not part of the layout.
        // The slot keeps the inherited ABI when the method overrides one a
        // virtual call reaches, and a checked-dynamic ABI of the declared
        // arity otherwise. The refusals below that protect dispatch (a
        // shadowed field or accessor, an inherited generic or statically
        // dispatched method) still reject the class.
        const signatureMark = memberRefusalMark(lowerer);
        let signature: ReturnType<Lowerer["lambdaSignature"]>;
        try {
          signature = lowerer.lambdaSignature(member);
        } catch (e) {
          if (!(e instanceof PoisonError) || !confinesMemberRefusals) throw e;
          const inherited = lowerer.findMethodOn(base, mName);
          if (
            fields.has(mName) ||
            redeclaresInheritedMember(lowerer, base, mName, true) ||
            findGenericMethodOn(lowerer, base, mName) ||
            (inherited &&
              (inherited.declarer.decl == null ||
                inherited.sig.async === true ||
                inherited.sig.gen !== undefined))
          )
            throw e;
          const refused = takeMemberRefusal(lowerer, signatureMark, memberDisplay(mName));
          if (refused === null) throw e;
          refuseMember(
            mName,
            mName,
            inherited
              ? { params: inherited.sig.params, ret: inherited.sig.ret }
              : {
                  params: member.parameters.nodes
                    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
                    .map((p): ParamShape => ({
                      type: DYN,
                      mode: p.dotDotDotToken
                        ? "dynRest"
                        : p.questionToken || p.initializer
                          ? "omittable"
                          : "required",
                    })),
                  ret: DYN,
                },
            refused,
            member.name,
          );
          continue;
        }
        const { shapes, funcType: ft } = signature;
        const fieldRet = ft.ret.kind === "promise" ? ft.ret.inner : ft.ret;
        if (returnsWidenedJsField(lowerer, decl, member, fields, fieldRet, runtimeOptionalFields)) {
          ft.ret = ft.ret.kind === "promise" ? { ...ft.ret, inner: DYN } : DYN;
        }
        if (lowerer.checkedVirtualJsMethods.has(member)) {
          for (const shape of shapes) {
            shape.type = DYN;
            if (shape.bodyType) shape.bodyType = DYN;
          }
          ft.params = shapes.map((shape) => shape.type);
          if (ft.ret.kind !== "void" || lowerer.checkedVirtualJsValueReturns.has(member))
            ft.ret = DYN;
        }
        // JS inference may retain only a symbol sentinel while a method
        // also returns values from an untyped mutable field or local.
        if (
          isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          !member.type &&
          !hasExplicitJsDocReturn(member) &&
          ft.ret.kind === "symbol"
        )
          ft.ret = DYN;
        if (
          isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          lowerer.prototypeMethodAccesses.has(mName) &&
          !lowerer.findMethodOn(base, mName)?.declarer.def.runtime &&
          shapes.every((p) => p.mode === "required" || p.mode === "omittable")
        ) {
          for (const shape of shapes) {
            shape.type = DYN;
            if (shape.bodyType) shape.bodyType = DYN;
          }
          ft.params = shapes.map((shape) => shape.type);
          // A GENERATOR method's result is the suspended generator its spawn
          // wrapper answers, so the generator kind IS the checked-crossable
          // ABI: dynFrom boxes a generator by reference and dyn calls resume
          // it through the dyn generator ops. Replacing it with plain DYN
          // would leave the method no representation at all (the generator
          // branch below needs the channels to build its metadata), which
          // fenced every `c.m` read on a prototype-accessed class. Only the
          // ARGUMENTS cross as checked values here.
          if (ft.ret.kind !== "void" && member.asteriskToken === undefined) ft.ret = DYN;
        }
        // JS subclasses can add parameters to a method. Reserve checked
        // argument slots in the base before constructing its vtable; shorter
        // bodies ignore them and omitted call arguments become undefined.
        const virtualArity = lowerer.virtualJsMethodArity.get(member) ?? shapes.length;
        if (
          virtualArity > shapes.length &&
          !bodyReadsArguments(member) &&
          shapes.every(
            (p) => p.type.kind === "dyn" && (p.mode === "required" || p.mode === "omittable"),
          )
        ) {
          while (shapes.length < virtualArity) shapes.push({ type: DYN, mode: "omittable" });
        }
        if (fields.has(mName)) {
          lowerer.unsupported("SC1090", member.name, "methods shadowing inherited fields");
        }
        if (redeclaresInheritedMember(lowerer, base, mName, true)) {
          lowerer.unsupported("SC1090", member.name, "methods shadowing inherited accessors");
        }
        if (findGenericMethodOn(lowerer, base, mName)) {
          lowerer.unsupported(
            "SC1090",
            member.name,
            `overriding the inherited generic method '${mName}' with a non-generic method (generic methods dispatch statically and would never reach this override)`,
          );
        }
        // Symbol-slot return refinement, INHERITED slots (own ctor-declared
        // slots refine in the post-scan pass below — the constructor hasn't
        // been scanned yet here, but base slots are already in
        // symbolFields/fields). Doing it before the exactness check keeps
        // a derived override of a refined base method agreeing.
        if (ft.ret.kind === "dyn") {
          const refined = symbolSlotReturnType(lowerer, member, symbolFields, fields);
          if (refined) ft.ret = refined;
        }
        // Overrides keep the inherited ABI signature. tsc's method
        // bivariance would let a narrowed parameter type through, and a
        // vtable-dispatched call could then hand the override a base
        // instance it reads out-of-bounds fields from — exactness keeps
        // every parameter slot sound. Nominal covariant returns share the
        // base pointer ABI while retaining their declared result type. Comparing
        // ABI types only (not modes) is deliberate: call sites complete
        // against the STATIC receiver's shape, so `m(x?: number)` and
        // `m(x: number | undefined)` interchange soundly in overrides.
        const overridden = lowerer.findMethodOn(base, mName);
        if (overridden && isJsSourceFile(ts.getSourceFileOfNode(member))) {
          // An unannotated JS override can return a checked value into
          // the inherited native ABI, just as its untyped parameters do.
          // Body lowering inserts the conversion at each return.
          if (
            !member.type &&
            ft.ret.kind === "dyn" &&
            overridden.sig.ret.kind !== "dyn" &&
            !overridden.sig.async &&
            !overridden.sig.gen
          )
            ft.ret = overridden.sig.ret;
          // Fluent overrides return the same native receiver. Keep the
          // inherited return ABI and upcast `this` when lowering returns.
          if (
            overridden.sig.ret.kind === "object" &&
            base &&
            (base.def.name === overridden.sig.ret.className ||
              lowerer.isSubclassOf(base.def.name, overridden.sig.ret.className)) &&
            returnsOnlyThis(member)
          )
            ft.ret = overridden.sig.ret;
          // An unannotated JS parameter can use the base's typed ABI.
          // Defaults stay local to each declaration, so only inherited
          // required/optional slots participate in this refinement.
          for (let i = 0; i < shapes.length; i++) {
            const parameter = member.parameters.nodes[i];
            const inherited = overridden.sig.params[i];
            if (
              parameter &&
              inherited &&
              !parameter.type &&
              !parameter.initializer &&
              !parameter.dotDotDotToken &&
              shapes[i]!.type.kind === "dyn" &&
              inherited.type.kind !== "dyn" &&
              (inherited.mode === "required" || inherited.mode === "omittable")
            ) {
              shapes[i] = { ...inherited };
            }
          }
        }
        // JS overrides may ignore trailing arguments. Retain the base's
        // checked-value ABI slots as unused parameters, and let shorter
        // calls fill them with undefined. Typed tails and rest/arguments
        // readers keep the exact-signature fence.
        if (
          overridden &&
          isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          shapes.length < overridden.sig.params.length &&
          !bodyReadsArguments(member) &&
          shapes.every(
            (p, i) =>
              (p.mode === "required" || p.mode === "omittable") &&
              typeEquals(p.type, overridden.sig.params[i]!.type),
          ) &&
          overridden.sig.params
            .slice(shapes.length)
            .every(
              (p) => p.type.kind === "dyn" && (p.mode === "required" || p.mode === "omittable"),
            )
        ) {
          shapes.push(
            ...overridden.sig.params
              .slice(shapes.length)
              .map((p): ParamShape => ({ type: p.type, mode: "omittable" })),
          );
        }
        // A TypeScript override of a JavaScript method (`class T extends
        // Agent` over an npm-static package) keeps the base's checked-value
        // ABI: each untyped base slot stays dyn, and the override's typed
        // parameter narrows from it at entry with a checked conversion. An
        // untyped base return takes the override's value boxed. Calls on
        // a statically typed receiver see the same ABI.
        if (
          overridden &&
          !isJsSourceFile(ts.getSourceFileOfNode(member)) &&
          overridden.declarer.decl !== null &&
          isJsSourceFile(ts.getSourceFileOfNode(overridden.declarer.decl)) &&
          member.asteriskToken === undefined &&
          !overridden.sig.async &&
          !overridden.sig.gen &&
          shapes.length <= overridden.sig.params.length &&
          shapes.every((p, i) => {
            const inherited = overridden.sig.params[i]!;
            return (
              (p.mode === "required" || p.mode === "omittable") &&
              p.bodyType === undefined &&
              (inherited.mode === "required" || inherited.mode === "omittable") &&
              (typeEquals(p.type, inherited.type) ||
                (inherited.type.kind === "dyn" && lowerer.dynConvertible(p.type)))
            );
          }) &&
          overridden.sig.params
            .slice(shapes.length)
            .every(
              (p) => p.type.kind === "dyn" && (p.mode === "required" || p.mode === "omittable"),
            )
        ) {
          for (let i = 0; i < shapes.length; i++) {
            const own = shapes[i]!;
            if (overridden.sig.params[i]!.type.kind === "dyn" && own.type.kind !== "dyn")
              shapes[i] = { type: DYN, mode: own.mode, entryNarrow: own.type };
          }
          shapes.push(
            ...overridden.sig.params
              .slice(shapes.length)
              .map((p): ParamShape => ({ type: p.type, mode: "omittable" })),
          );
          if (
            overridden.sig.ret.kind === "dyn" &&
            ft.ret.kind !== "dyn" &&
            ft.ret.kind !== "void" &&
            lowerer.dynConvertible(ft.ret)
          )
            ft.ret = DYN;
          ft.params = shapes.map((shape) => shape.type);
        }
        if (
          overridden &&
          member.asteriskToken === undefined &&
          (overridden.sig.params.length !== shapes.length ||
            !overridden.sig.params.every((p, i) => typeEquals(p.type, shapes[i]!.type)) ||
            !typeEquals(
              overridden.sig.ret,
              overrideReturnAbi(lowerer, ft.ret, overridden.sig.ret, className, base),
            ))
        ) {
          const jsMember = isJsSourceFile(ts.getSourceFileOfNode(member));
          const fencedJsOverride =
            jsMember &&
            overridden.declarer.decl !== null &&
            isJsSourceFile(ts.getSourceFileOfNode(overridden.declarer.decl)) &&
            overridden.sig.gen === undefined;
          // A TypeScript override that only changes the result, into a
          // type that converts into the inherited one (`Promise<void>` over
          // an `any` base, `string | undefined` over `string`): the slot
          // keeps the inherited ABI and converts the body's result at the
          // boundary (lowerClassMethodMemberInner).
          const ownAsync =
            member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
          if (
            !fencedJsOverride &&
            !perEvaluationClass(decl) &&
            overridden.sig.gen === undefined &&
            // An async base's slot answers its promise: a Promise type, or
            // the checked-dynamic value of an untyped async method.
            (overridden.sig.async !== true ||
              overridden.sig.ret.kind === "promise" ||
              overridden.sig.ret.kind === "dyn") &&
            !overridden.sig.abstract &&
            // An override may declare extra TRAILING optional or defaulted
            // parameters. The inherited ABI stops at the base arity, so the
            // slot function supplies the omitted value for each of them and
            // the body's own prologue applies the default — exactly what
            // Node does for a call that passes only the base arguments. A
            // body reading `arguments` would see the completed count, so it
            // keeps the fence.
            // An override may also declare FEWER parameters than its base
            // (a TypeScript class): the slot drops the arguments past the
            // override's last parameter, as Node does for a function called
            // with more arguments than it declares. A body reading
            // `arguments` would miss them, so it keeps the fence.
            (shapes.length >= overridden.sig.params.length || confinesMemberRefusals) &&
            (shapes.length === overridden.sig.params.length || !bodyReadsArguments(member)) &&
            // A JavaScript method needs no `?` on a parameter the inherited
            // ABI does not carry: a caller that stops at the inherited
            // arity passes nothing and JavaScript binds undefined, which is
            // what the slot supplies (`toString(compact)` over Error's).
            shapes
              .slice(overridden.sig.params.length)
              .every((p) => p.mode === "omittable" || jsMember) &&
            overridden.sig.params.every(
              (p, i) =>
                (p.mode === "required" || p.mode === "omittable") &&
                // An inherited argument the override does not declare is
                // dropped at the slot.
                (i >= shapes.length ||
                  // Each inherited argument converts into the override's
                  // parameter: equal, a checked extraction from an `any`
                  // slot, or a widening (a contravariant parameter).
                  (p.mode === shapes[i]!.mode &&
                    (typeEquals(p.type, shapes[i]!.type) ||
                      (p.type.kind === "dyn" &&
                        canDynCheckTo(
                          shapes[i]!.type,
                          (id) => lowerer.shapes.get(id),
                          (id) => lowerer.unions.get(id),
                        )) ||
                      lowerer.coercibleValue(p.type, shapes[i]!.type))) ||
                  // Or a NARROWING (method parameters are bivariant): the
                  // override declares an arm of the inherited union, the
                  // value without `undefined` of an optional parameter, or
                  // a subclass of the inherited class. The slot checks the
                  // argument into the declared type and throws for a value
                  // outside it (override-parameter-narrowing.ts).
                  (confinesMemberRefusals &&
                    (shapes[i]!.mode === "required" || shapes[i]!.mode === "omittable") &&
                    overrideParameterNarrows(lowerer, p.type, shapes[i]!.type, {
                      className,
                      base,
                    }))),
            ) &&
            (ownAsync ? ft.ret.kind === "promise" : true) &&
            (typeEquals(ft.ret, overridden.sig.ret) ||
              (overridden.sig.ret.kind === "dyn"
                ? ft.ret.kind !== "void" && lowerer.dynConvertible(ft.ret)
                : lowerer.coercibleValue(ft.ret, overridden.sig.ret) ||
                  // A promise whose payload widens into the inherited one
                  // (`Promise<void>` over an untyped async `Promise<any>`).
                  (ft.ret.kind === "promise" &&
                    overridden.sig.ret.kind === "promise" &&
                    lowerer.promisePayloadWidens(ft.ret, overridden.sig.ret)) ||
                  // A JavaScript override's inferred `any` result checks
                  // into the inherited type (`toString() { return
                  // this.message }` over Error's).
                  (ft.ret.kind === "dyn" &&
                    isJsSourceFile(ts.getSourceFileOfNode(member)) &&
                    overridden.sig.ret.kind !== "void" &&
                    canDynCheckTo(
                      overridden.sig.ret,
                      (id) => lowerer.shapes.get(id),
                      (id) => lowerer.unions.get(id),
                    ))))
          ) {
            returnAdapters.set(mName, { params: [...shapes], ret: ft.ret, async: ownAsync });
            shapes.splice(0, shapes.length, ...overridden.sig.params);
            ft.ret = overridden.sig.ret;
            if (overridden.sig.async === true) thunkAsyncSlot(overridden, mName);
          } else if (
            fencedJsOverride ||
            // The TypeScript form (class-member-refusals.ts): the inherited
            // method dispatches through its slot (it is neither async nor
            // a generator, which dispatch statically, and its class is the
            // program's), so a call through a base-typed receiver reaches
            // the fence, and a use through this class is a build error.
            (confinesMemberRefusals &&
              overridden.declarer.decl != null &&
              overridden.sig.async !== true &&
              overridden.sig.gen === undefined)
          ) {
            // A dormant JS method must not poison the whole class. Keep
            // the inherited call/dispatch ABI and refuse at method entry;
            // lowering this body with the base signature would change JS.
            const returnOnly =
              overridden.sig.params.length === shapes.length &&
              overridden.sig.params.every((p, i) => typeEquals(p.type, shapes[i]!.type)) &&
              !member.parameters.nodes.some((parameter, index) => {
                if (!parameter.initializer) return false;
                const baseMember = overridden.declarer.decl?.members?.nodes.find(
                  (candidate) =>
                    ts.isMethodDeclaration(candidate) &&
                    classMemberNameOf(lowerer, candidate.name) === mName,
                );
                const inherited =
                  baseMember && ts.isMethodDeclaration(baseMember)
                    ? baseMember.parameters.nodes[index]?.initializer
                    : undefined;
                if (!inherited) return false;
                const ownType = lowerer.mapTypeOf(lowerer.typeOf(parameter.initializer));
                const baseType = lowerer.mapTypeOf(lowerer.typeOf(inherited));
                return ownType !== null && baseType !== null && !typeEquals(ownType, baseType);
              });
            const fence = unsupportedDiag(
              "SC1090",
              locOf(member.name),
              // A TypeScript override keeps the text its class rejection had.
              !fencedJsOverride
                ? "overriding a method with a different signature (parameter types must match the base declaration exactly; returns may narrow to a subclass)"
                : returnOnly
                  ? `overriding method '${mName}' with a different return type (the native return type must match the base declaration exactly)`
                  : `overriding method '${mName}' with a different signature (the native parameter types must match the base declaration exactly; returns may narrow to a subclass)`,
            );
            methodEntryFences.set(mName, fence);
            if (!fencedJsOverride)
              refusedMembers.set(mName, { display: memberDisplay(mName), diags: [fence] });
            shapes.splice(0, shapes.length, ...overridden.sig.params);
            ft.ret = overridden.sig.ret;
          } else {
            lowerer.unsupported(
              "SC1090",
              member.name,
              "overriding a method with a different signature (parameter types must match the base declaration exactly; returns may narrow to a subclass)",
            );
          }
        }
        // A return narrowed to part of an inherited union returns through
        // the union ABI; call sites narrow it back to the declared type.
        if (overridden?.sig.ret.kind === "union" && !typeEquals(ft.ret, overridden.sig.ret)) {
          ft.ret = overridden.sig.ret;
          lowerer.unionReturnOverrides.add(member);
        }
        const asyncMember =
          member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
        // Async methods dispatch STATICALLY (the body enters through its
        // fiber spawn wrapper; vtable slots hold raw implementations) —
        // an override chain touching an async method on either end would
        // put a spawn wrapper behind a virtual slot, so it fences.
        // An override chain touching async methods dispatches through
        // plain slot functions that return the body's promise: the async
        // bodies lower as `%C.m$own` behind them (thunkAsyncSlot).
        if (
          overridden &&
          !returnAdapters.has(mName) &&
          !refusedMembers.has(mName) &&
          (asyncMember || overridden.sig.async === true) &&
          !perEvaluationClass(decl) &&
          member.asteriskToken === undefined &&
          overridden.sig.gen === undefined &&
          !overridden.sig.abstract &&
          ft.ret.kind === "promise" &&
          typeEquals(ft.ret, overridden.sig.ret) &&
          overridden.sig.params.length === shapes.length &&
          overridden.sig.params.every(
            (p, i) => typeEquals(p.type, shapes[i]!.type) && p.mode === shapes[i]!.mode,
          )
        ) {
          if (overridden.sig.async === true) thunkAsyncSlot(overridden, mName);
          if (asyncMember)
            returnAdapters.set(mName, { params: [...shapes], ret: ft.ret, async: true });
        }
        if (
          overridden &&
          !returnAdapters.has(mName) &&
          (asyncMember || overridden.sig.async === true)
        ) {
          const message = `overriding ${overridden.sig.async === true ? "the async method" : "a method with an async method"} '${mName}' (async methods dispatch statically — the vtable slot machinery has no fiber-spawn story)`;
          if (isJsSourceFile(ts.getSourceFileOfNode(member)))
            methodEntryFences.set(mName, unsupportedDiag("SC1090", locOf(member.name), message));
          // A refused override (above) is already a plain function that
          // throws at entry behind a slot of a synchronous method.
          else if (!refusedMembers.has(mName)) lowerer.unsupported("SC1090", member.name, message);
        }
        if (
          overridden &&
          (member.asteriskToken !== undefined || overridden.sig.gen !== undefined)
        ) {
          const message = `overriding the generator method '${mName}' (generator methods dispatch statically — a virtual slot cannot enter their spawn wrapper)`;
          if (isJsSourceFile(ts.getSourceFileOfNode(member)))
            methodEntryFences.set(mName, unsupportedDiag("SC1090", locOf(member.name), message));
          else lowerer.unsupported("SC1090", member.name, message);
        }
        // A GENERATOR method carries its channels on the sig:
        // the body lowers as a generator IrFunction (`this` as param 0),
        // and every call — direct by construction — enters through the
        // emitted gen-spawn wrapper, answering the suspended generator.
        if (member.asteriskToken !== undefined) {
          if (ft.ret.kind !== "generator")
            lowerer.badType(member.name, lowerer.typeOf(member.name));
          methods.set(mName, {
            params: shapes,
            ret: ft.ret,
            gen: generatorMeta(lowerer, ft.ret),
            ...(asyncMember ? { async: true as const } : {}),
          });
        } else {
          methods.set(
            mName,
            asyncMember && !returnAdapters.has(mName) && !refusedMembers.has(mName)
              ? { params: shapes, ret: ft.ret, async: true as const }
              : { params: shapes, ret: ft.ret },
          );
        }
        // Overrides keep the inherited ABI exactly, so only non-override
        // methods may still refine once the ctor scan runs.
        if (ft.ret.kind === "dyn" && !overridden) {
          dynRetMethods.set(mName, member);
        }
      } else if (ts.isGetAccessor(member) || ts.isSetAccessor(member)) {
        // Accessors are methods with property syntax: `get x()` collects
        // as the method entry "get:x" (a name no user identifier can
        // spell, so it can never collide with a real method) and `set x`
        // as "set:x" — every downstream mechanism (override exactness,
        // whole-program devirtualization, vtable slots, may-throw) then
        // applies verbatim, with the get and set halves independent.
        const isGet = ts.isGetAccessor(member);
        // #private accessors collect as "get:#x"/"set:#x" — the same
        // reserved spelling, one more unspellable segment.
        const prop = classMemberNameOf(lowerer, member.name);
        if (prop === null) {
          lowerer.unsupported("SC1090", member, "computed accessor names");
        }
        if (ts.isComputedPropertyName(member.name)) {
          const key = classSymbolKeyOf(lowerer, member.name.expression);
          if (key) {
            if (
              [...symbolMethods, ...symbolFields].some(
                ([identity, name]) => name === prop && identity !== key.identity,
              )
            ) {
              lowerer.unsupported(
                "SC1090",
                member.name,
                `distinct symbol keys sharing the printable name '${symbolFieldDisplayName(prop)}' in one class`,
              );
            }
            symbolMethods.set(key.identity, prop);
          }
        }
        // ABSTRACT accessors are the abstract-method story with property
        // syntax: body-less by definition, they enter `methods` (marked
        // abstract) as their "get:x"/"set:x" halves — slot declaration
        // and override exactness verbatim; no module function exists.
        const abstractAccessor =
          ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword) === true;
        if (!member.body && !abstractAccessor)
          lowerer.unsupported("SC1090", member, "bodyless accessors");
        const mName = `${isGet ? "get" : "set"}:${prop}`;
        if (
          fields.has(prop) &&
          isJsSourceFile(ts.getSourceFileOfNode(decl)) &&
          base?.fields.has(prop) &&
          !fieldOrder.some((field) => field.name === prop)
        ) {
          // JS may override an inherited data field with a prototype
          // accessor. Retain the base storage prefix for its constructor;
          // property dispatch on this subclass selects the accessor.
          fields.delete(prop);
        }
        if (
          fields.has(prop) &&
          !(
            (prop === "message" || prop === "name") &&
            base &&
            (base.def.name === "%Error" || lowerer.isSubclassOf(base.def.name, "%Error"))
          )
        ) {
          // tsc rejects field/accessor mixing (TS2610/2611); defensive.
          lowerer.unsupported("SC1090", member.name, "accessors sharing a name with a field");
        }
        // tsc rejects an accessor over an inherited method too (TS2423),
        // and a suppressed error still compiles: a call through the base
        // class would run the inherited method where Node reads the
        // accessor (redeclaresInheritedMember).
        if (
          redeclaresInheritedMember(lowerer, base, prop, false) ||
          findGenericMethodOn(lowerer, base, prop)
        ) {
          lowerer.unsupported("SC1090", member.name, "accessors shadowing inherited methods");
        }
        // An accessor half refused without rejecting the class
        // (class-member-refusals.ts): its type has no mapping, or differs
        // from its twin's or from the inherited accessor's. The half keeps
        // its slot under the type the property already has (the twin's,
        // else the inherited one, else checked-dynamic), and its function
        // throws at entry. The other half is not affected.
        const accessorMark = memberRefusalMark(lowerer);
        const refuseAccessor = (type: IrType, diag?: ScrDiagnostic): boolean => {
          const refused = diag
            ? { display: memberDisplay(prop), diags: [diag] }
            : takeMemberRefusal(lowerer, accessorMark, memberDisplay(prop));
          if (refused === null) return false;
          refuseMember(
            mName,
            prop,
            isGet ? { params: [], ret: type } : { params: [{ type, mode: "required" }], ret: VOID },
            refused,
            member.name,
          );
          accessorNodes.set(mName, member);
          return true;
        };
        const confinesAccessor = confinesMemberRefusals && !abstractAccessor;
        const ownTwin = methods.get(`${isGet ? "set" : "get"}:${prop}`);
        const inheritedAccessor = lowerer.findMethodOn(base, mName);
        const propertyType = (): IrType =>
          ownTwin
            ? isGet
              ? ownTwin.params[0]!.type
              : ownTwin.ret
            : inheritedAccessor
              ? isGet
                ? inheritedAccessor.sig.ret
                : inheritedAccessor.sig.params[0]!.type
              : DYN;
        const accessorSignature = (): { params: ParamShape[]; ret: IrType } => {
          if (!isGet) {
            // tsc rejects optional/default/rest setter params (TS1051-53).
            return { params: lowerer.paramShapes(member.parameters.nodes), ret: VOID };
          }
          let ret = lowerer.declaredReturnType(member, member.name);
          // A getter that never returns a value: typed `never` (it only
          // throws, Next.js's removed `page`/`ua` getters) or, unannotated
          // with no return statement, inferred `void`. A read answers
          // undefined or throws, so the property takes the checked-dynamic
          // slot instead of VOID.
          if (
            ret.kind === "void" &&
            (lowerer.typeOf(member.name).flags & (ts.TypeFlags.Never | ts.TypeFlags.Void)) !== 0
          )
            ret = DYN;
          if (ret.kind === "void") lowerer.badType(member.name, lowerer.typeOf(member.name));
          return { params: [], ret };
        };
        let sig: { params: ParamShape[]; ret: IrType };
        try {
          sig = accessorSignature();
        } catch (e) {
          if (
            !(e instanceof PoisonError) ||
            !confinesAccessor ||
            (inheritedAccessor && inheritedAccessor.declarer.decl == null)
          )
            throw e;
          if (!refuseAccessor(propertyType())) throw e;
          continue;
        }
        if (
          lowerer.checkedVirtualJsAccessors.has(member) ||
          lowerer.jsWidenedAccessors.has(member)
        ) {
          if (isGet) sig.ret = DYN;
          else for (const parameter of sig.params) parameter.type = DYN;
        }
        // A get/set pair may declare different types (tsc 5.1+ admits
        // unrelated annotated halves, as WebIDL attributes whose setter
        // converts its input do): each half keeps its own signature, a read
        // calls the getter and a write converts its value into the setter's
        // parameter type (classFieldTarget picks the type by the access).
        // Same exactness rule as methods — an accessor override keeps
        // the overridden accessor's type (getter return / setter param).
        const overridden = lowerer.findMethodOn(base, mName);
        // A getter narrowed to part of its base's union return (`get
        // ownerDocument(): Document` over `Document | null`), which tsc
        // admits because the property type only narrows: it returns
        // through the base's union ABI, as a method override narrowed the
        // same way does, and a read the checker types as the narrower type
        // narrows the value back. A setter whose parameter narrows keeps the
        // refusal: the base's slot can hand it a value its type excludes.
        // A getter narrowed to a subclass of its base's class return (`get
        // pet(): Dog` over `Animal`) shares the base's pointer ABI, as a
        // nominal covariant method return does.
        if (
          isGet &&
          overridden &&
          overridden.sig.params.length === 0 &&
          !typeEquals(overridden.sig.ret, sig.ret) &&
          ((overridden.sig.ret.kind === "union" &&
            unionHoldsEveryArm(lowerer, overridden.sig.ret.unionId, sig.ret)) ||
            (overridden.sig.ret.kind === "object" &&
              sig.ret.kind === "object" &&
              lowerer.isSubclassOf(sig.ret.className, overridden.sig.ret.className)))
        )
          sig.ret = overridden.sig.ret;
        if (
          overridden &&
          (overridden.sig.params.length !== sig.params.length ||
            !overridden.sig.params.every((p, i) => typeEquals(p.type, sig.params[i]!.type)) ||
            !typeEquals(overridden.sig.ret, sig.ret))
        ) {
          const message =
            "overriding an accessor with a different type (a getter may narrow its base getter's type; a setter's parameter must match the base declaration exactly)";
          if (confinesAccessor && overridden.declarer.decl != null) {
            refuseAccessor(
              isGet ? overridden.sig.ret : overridden.sig.params[0]!.type,
              unsupportedDiag("SC1090", locOf(member.name), message),
            );
            continue;
          }
          lowerer.unsupported("SC1090", member.name, message);
        }
        methods.set(mName, abstractAccessor ? { ...sig, abstract: true } : sig);
        // Abstract accessors stay OUT of accessorNodes: they are erased
        // at runtime (nothing shadows an inherited pair, nothing needs a
        // synthesized throwing setter) — the partial-override analysis
        // below reasons about accessors that EXIST on the instance.
        if (!abstractAccessor) accessorNodes.set(mName, member);
      } else if (ts.isIndexSignatureDeclaration(member)) {
        // An index signature declares no storage: JavaScript emits nothing
        // for it, like a `declare` field. It only tells the checker that a
        // name the class does not declare may be on the instance, and such
        // a name is read and written where every undeclared property of a
        // class instance already lives, the instance's checked-dynamic view
        // (the member read's and write's own fallbacks; `(x as any).name`
        // reaches the same property). A `number` key names the same
        // properties (JavaScript keys are strings). A read through a typed
        // value keeps the undefined of an absent property as the value type
        // armed with undefined, as a record index-signature read does.
        if (!indexSignatureLowers(lowerer, member)) {
          lowerer.unsupported(
            "SC1090",
            member,
            "a class index signature whose key is not 'string' or 'number', or whose value type does not compile",
          );
        }
      } else if (!ts.isSemicolonClassElement(member)) {
        lowerer.unsupported("SC1090", member, `syntax '${ts.syntaxKindName(member.kind)}'`);
      }
    }

    // Parameter properties join the shape FIRST among own fields —
    // Node's transform hoists their definitions above every declared
    // field (probed: `constructor(public x, private w)` after a declared
    // `z` still prints `{ x, w, z }`), so layout/inspect order follows.
    // No definite-assignment analysis applies: the constructor assigns
    // them unconditionally (paramPropInitStmts).
    if (paramProps.length > 0) {
      for (const pp of paramProps) fields.set(pp.name, pp.type);
      fieldOrder.unshift(
        ...paramProps.map((pp): ClassInfo["fieldOrder"][number] => ({
          name: pp.name,
          type: pp.type,
          initializer: undefined,
        })),
      );
    }

    // A field of a class below one with an index signature: Node creates it
    // when the base constructor returns, so it follows every property that
    // constructor added under an undeclared name (`Object.keys`,
    // `JSON.stringify` and `for...in` list `added` before the field). A
    // native instance lists its declared fields first, whichever class
    // declares them, so the order would differ without a diagnostic.
    if (fieldOrder.some((field) => field.redeclared !== true)) {
      for (let ancestor = base; ancestor; ancestor = ancestor.base) {
        // A generic instance's base is its own family: the same declaration.
        if (ancestor.decl === decl) continue;
        if (ancestor.decl?.members.nodes.some(isInstanceIndexSignature)) {
          lowerer.unsupported(
            "SC1090",
            decl.name ?? decl,
            `declaring instance fields in a class that extends '${ancestor.decl.name?.text ?? "a class"}', a class with an index signature (Node creates a subclass's fields after the properties the base constructor added, and a compiled instance lists declared fields first; declare the fields in the class that has the index signature)`,
          );
        }
      }
    }

    // The same order, inside the class that declares the signature: a
    // property written through it before the declared fields all exist is
    // listed by Node before the later fields, and a compiled instance lists
    // declared fields first. The write can only run that early from a field
    // initializer that reaches the instance (it mentions `this` or calls
    // something), the class's own or a base class's, or from a base
    // constructor that calls out or hands the instance out while a class
    // below it still has fields to define. Each of those is refused; what
    // cannot be decided here is refused too. A constructor of the class
    // itself runs after its fields exist, so writes there list as in Node.
    if (decl.members.nodes.some(isInstanceIndexSignature)) {
      const order =
        "a property written through the signature before the declared fields all exist is listed by Node before the later fields, and a compiled instance lists declared fields first";
      const own = initializerReachingInstance(decl);
      if (own) {
        lowerer.unsupported(
          "SC1090",
          own,
          `a field initializer that mentions 'this' or calls a function, in a class with an index signature (${order}; assign the field in the constructor instead)`,
        );
      }
      let fieldsBelow = fieldOrder.some((field) => field.redeclared !== true);
      for (let ancestor = base; ancestor; ancestor = ancestor.base) {
        if (ancestor.decl === null || ancestor.decl === decl) continue;
        const ancestorName = ancestor.decl.name?.text ?? "a class";
        if (initializerReachingInstance(ancestor.decl)) {
          lowerer.unsupported(
            "SC1090",
            decl.name ?? decl,
            `an index signature in a class that extends '${ancestorName}', which has a field initializer that mentions 'this' or calls a function (${order})`,
          );
        }
        const accessorOf = (name: string): boolean =>
          lowerer.findMethodOn(ancestor, `get:${name}`) !== null ||
          lowerer.findMethodOn(ancestor, `set:${name}`) !== null;
        const erasedNames = ancestor.erasedFields;
        const slotNames = ancestor.fields;
        if (fieldsBelow && constructorReachesInstance(ancestor.decl, accessorOf)) {
          lowerer.unsupported(
            "SC1090",
            decl.name ?? decl,
            `an index signature in a class with instance fields below '${ancestorName}', whose constructor calls a function or hands the instance out (${order})`,
          );
        } else if (
          fieldsBelow &&
          // A field declared with `declare` has no slot: assigning it in
          // the constructor creates the property then, before the fields
          // below exist, exactly like a write through the signature.
          constructorReachesInstance(
            ancestor.decl,
            (name) => erasedNames?.has(name) === true && !slotNames.has(name),
          )
        ) {
          lowerer.unsupported(
            "SC1090",
            decl.name ?? decl,
            `an index signature in a class with instance fields below '${ancestorName}', whose constructor uses a field declared with 'declare' (it exists only once it is assigned; ${order})`,
          );
        }
        if (ancestor.fieldOrder.some((field) => field.redeclared !== true)) fieldsBelow = true;
      }
    }

    // Fields read before their first assignment. Construction that exposes
    // the instance (a method call, an argument, a callback, a base
    // constructor that does either) before assigning a field lets other
    // code read the field while Node still holds undefined. A class-typed
    // field in that position, and any other field that the code
    // construction runs through `this` reads (construction-reads.ts), takes
    // the deferred-init representation, whose slot starts as undefined and
    // whose reads check it. Fields assigned before any exposure keep their
    // plain reads.
    const derived =
      decl.heritageClauses?.nodes.some((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword) ??
      false;
    // A generic family is not emitted, and a mixin's class is collected per
    // call site over another base: they only report whether construction
    // exposes the instance. A generic instance is analyzed like any class;
    // the answer depends on the declaration alone, so every instance of a
    // family takes the same slots.
    const escape: { escapes: boolean; assigned: Set<string> | null } =
      familyMode || mixin
        ? { escapes: derived, assigned: null }
        : constructionEscape({
            ctor,
            fields: fieldOrder.flatMap((f) =>
              paramProps.some((pp) => pp.name === f.name)
                ? []
                : [{ name: f.name, initializer: f.initializer }],
            ),
            paramProps: paramProps.map((pp) => pp.name),
            derived,
            baseEscapes:
              base === null ||
              callableBase !== undefined ||
              factoryBaseExpression !== undefined ||
              base.constructionEscapes === true,
            isField: (name) =>
              fields.has(name) &&
              !methods.has(`set:${name}`) &&
              !lowerer.findMethodOn(base, `set:${name}`),
            privateMethodBody: (call) => {
              const callee = call.expression;
              if (!ts.isPropertyAccessExpression(callee)) return null;
              const name = callee.name.text;
              const declaration = decl.members.nodes.find(
                (member): member is ts.MethodDeclaration =>
                  ts.isMethodDeclaration(member) &&
                  member.body !== undefined &&
                  (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
                  member.name.text === name,
              );
              if (!declaration?.body || declaration.asteriskToken) return null;
              const modifiers = ts.getModifiers(declaration) ?? [];
              if (
                modifiers.some(
                  (m) =>
                    m.kind === ts.SyntaxKind.StaticKeyword || m.kind === ts.SyntaxKind.AsyncKeyword,
                )
              )
                return null;
              const isPrivate =
                ts.isPrivateIdentifier(declaration.name) ||
                modifiers.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword);
              return isPrivate ? declaration.body : null;
            },
          });
    // The deferred definite-assignment check: a field on the unguarded
    // list passes only with an unconditional `this.x = ...` at the
    // constructor's TOP LEVEL — the same standard the JS-class path
    // below applies to constructor-declared fields. Anything less
    // (conditional branches, assignment in a method, no constructor at
    // all) leaves a window where Node reads undefined and these layouts
    // would read zeroed memory, so it fences instead.
    const deferredInitFields = new Set<string>(base?.deferredInitFields ?? []);
    if (unguardedFields.length > 0) {
      const topAssigned = new Set<string>();
      for (const stmt of ctor?.body?.statements?.nodes ?? []) {
        if (
          ts.isExpressionStatement(stmt) &&
          ts.isBinaryExpression(stmt.expression) &&
          stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(stmt.expression.left) &&
          stmt.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          topAssigned.add(stmt.expression.left.name.text);
        } else if (
          ts.isExpressionStatement(stmt) &&
          ts.isBinaryExpression(stmt.expression) &&
          stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isElementAccessExpression(stmt.expression.left) &&
          stmt.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const key = stmt.expression.left.argumentExpression;
          const name = classSymbolKeyOf(lowerer, key)?.fieldName ?? lowerer.foldedStringKeyOf(key);
          if (name !== null) topAssigned.add(name);
        }
      }
      for (const f of unguardedFields) {
        if (topAssigned.has(f.name) || escape.assigned?.has(f.name)) continue;
        // DEFERRED INITIALIZATION (the Output.initialize idiom —
        // `stream!: T` assigned inside a method the constructor calls):
        // the slot becomes the undefined-armed union — allocation writes
        // the interned undefined (Node's pre-assignment value), writes
        // wrap, and reads CHECKED-extract the declared type, trapping a
        // genuinely-unassigned read with the catchable TypeError.
        // Only single-arm declared types take the deferral (the checked
        // extraction targets one arm); union-typed `!` fields keep the
        // fence.
        const declared = fields.get(f.name);
        const armable =
          declared !== undefined &&
          !isUnitType(declared) &&
          declared.kind !== "union" &&
          declared.kind !== "dyn" &&
          declared.kind !== "map" &&
          declared.kind !== "generator" &&
          declared.kind !== "void" &&
          declared.kind !== "caught";
        const armed = armable ? lowerer.withUndefinedArm(declared) : null;
        if (armed !== null && armed.kind === "union") {
          fields.set(f.name, armed);
          const fo = fieldOrder.find((x) => x.name === f.name);
          if (fo) fo.type = armed;
          deferredInitFields.add(f.name);
          continue;
        }
        lowerer.unsupported("SC1090", f.node, f.why);
      }
    }

    if (escape.assigned) {
      let earlyReads: ConstructionReads | null = null;
      for (const f of fieldOrder) {
        if (f.redeclared || escape.assigned.has(f.name) || deferredInitFields.has(f.name)) continue;
        if (paramProps.some((pp) => pp.name === f.name)) continue;
        const declared = fields.get(f.name);
        if (declared === undefined) continue;
        // A class-typed field takes the checked slot on any early exposure:
        // its slot is the nullable instance pointer either way. Every other
        // field takes it only when code that construction runs through
        // `this` reads it before the field's assignment (a method the
        // constructor calls, or the override a derived class gives a method
        // its base constructor calls): their other early exposures keep the
        // plain slot.
        if (declared.kind !== "object" || lowerer.classes.get(declared.className)?.def.runtime) {
          if (earlyReads === null) {
            const bases: ts.ClassLikeDeclaration[] = [];
            for (let b = base; b; b = b.base) if (b.decl) bases.push(b.decl);
            earlyReads = constructionReads(decl, bases, lowerer.classHierarchy());
          }
          if (!earlyReads.early(f.name)) continue;
        }
        const armed = deferredSlotType(lowerer, declared);
        if (armed === null) continue;
        fields.set(f.name, armed);
        f.type = armed;
        deferredInitFields.add(f.name);
        lowerer.runtimeOptionalProvenance?.note(
          "unassigned-field-read",
          decl.members.nodes.find(
            (member) =>
              ts.isPropertyDeclaration(member) &&
              (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
              member.name.text === f.name,
          ) ?? decl,
          undefined,
          lowerer.fmt(declared),
        );
      }
    }

    // Partial overrides of an inherited accessor pair. JS gives the
    // derived class ONE own accessor property that SHADOWS the whole
    // inherited pair — the missing half does NOT resolve to the base's
    // (verified against Node):
    //   - getter-only override where the chain has a setter: a write
    //     through a base-typed reference (tsc-clean — the base has a
    //     setter) throws TypeError at runtime. Matched exactly: a
    //     synthesized throwing setter fills the derived class's slot.
    //   - setter-only override where the chain has a getter: a read
    //     through a base-typed reference yields undefined — a value
    //     these property types cannot represent. Rejected.
    const throwingSetters: string[] = [];
    for (const [mName, node] of accessorNodes) {
      const prop = mName.slice(4);
      if (mName.startsWith("get:") && !accessorNodes.has(`set:${prop}`)) {
        // An ABSTRACT inherited setter is erased at runtime — there is
        // no accessor pair to shadow, so no throwing setter to
        // synthesize (tsc makes an instantiable class implement it, and
        // that implementation shadows nothing either).
        const baseSet = lowerer.findMethodOn(base, `set:${prop}`);
        if (baseSet && baseSet.sig.abstract !== true) {
          if (!typeEquals(baseSet.sig.params[0]!.type, methods.get(mName)!.ret)) {
            // Unreachable when the base pair agrees (induction through
            // the exactness rule); a base setter-only + new getter of a
            // different type would break the slot signature.
            lowerer.unsupported(
              "SC1090",
              node.name,
              "accessors whose getter and inherited setter types differ",
            );
          }
          methods.set(`set:${prop}`, { params: [baseSet.sig.params[0]!], ret: VOID });
          throwingSetters.push(prop);
        }
      }
      if (mName.startsWith("set:") && !accessorNodes.has(`get:${prop}`)) {
        // The abstract-inherited-getter case is the same erasure story.
        const baseGet = lowerer.findMethodOn(base, `get:${prop}`);
        if (baseGet && baseGet.sig.abstract !== true) {
          lowerer.unsupported(
            "SC1090",
            node.name,
            `overriding only the setter of an inherited accessor pair (JS shadows the inherited getter — reads of '${prop}' would yield undefined; declare the getter too)`,
          );
        }
      }
    }

    // JavaScript classes declare fields by ASSIGNMENT: `this.x = v` in
    // the constructor IS the declaration (checkJs infers the property —
    // its type is the checker's, exactly like an annotated field). The
    // supported form is a definite assignment at the constructor's TOP
    // LEVEL, in source order — the layout is then as fixed as a TS field
    // list and the assignment itself doubles as the initializer (fields
    // are zero until the ctor body runs, same as TS's ctor-assigned
    // declared fields). Properties the checker infers from anywhere else
    // (conditional branches, methods) would be readable before any
    // assignment ran — the zeroed-memory trap a TS declaration order
    // forbids via strictPropertyInitialization — so they keep a named
    // fence instead of reading undefined without a diagnostic.
    if (isJsSourceFile(ts.getSourceFileOfNode(decl))) {
      const hasAccessor = (name: string): boolean =>
        methods.has(`get:${name}`) ||
        methods.has(`set:${name}`) ||
        lowerer.findMethodOn(base, `get:${name}`) !== null ||
        lowerer.findMethodOn(base, `set:${name}`) !== null;
      // Named classes (declarations and self-binding expressions) resolve
      // by name; the nameless default-export declaration by its module's
      // default-export symbol.
      const classSym = decl.name
        ? lowerer.checker.getSymbolAtLocation(decl.name)
        : ts.isClassDeclaration(decl)
          ? declSymbolOf(lowerer, decl)
          : undefined;
      const instType = classSym ? lowerer.checker.getDeclaredTypeOfSymbol(classSym) : undefined;
      // A runtime-provided base (`extends Array`, a builtin with no program
      // declaration, so no ClassInfo base): an assignment to a name its
      // instance type declares (`this.length = 0`) writes the inherited
      // property, as in Node, instead of declaring an own field over it.
      const builtinBaseTypes =
        base === null && instType && (instType.flags & ts.TypeFlags.Object) !== 0
          ? lowerer.checker.getBaseTypes(instType as ts.InterfaceType)
          : [];
      const builtinBaseDeclares = (name: string): boolean =>
        builtinBaseTypes.some((t) => lowerer.checker.getPropertyOfType(t, name) !== undefined);
      // LATE-BOUND properties (the checker's `__@name@id` spelling —
      // `this[kLimit] = v` where kLimit is a unique symbol const) by
      // their KEY symbol: the scan below needs the checker's property
      // type (tsc types computed declarations with unique-symbol keys
      // statically, exactly like named ones) but getSymbolAtLocation
      // answers null on element-access declaration sites, so the link
      // goes through the key.
      const lateBoundByKey = new Map<ts.Symbol, ts.Symbol>();
      for (const p of instType ? lowerer.checker.getPropertiesOfType(instType) : []) {
        if (!ts.symbolName(p).startsWith("__@")) continue;
        const keySym = lateBoundKeySymOf(lowerer, p);
        if (keySym) lateBoundByKey.set(keySym, p);
      }
      // A subclass field created before anything can observe the instance
      // keeps its type: super() cannot run code that reads it earlier.
      const baseConstruction =
        base && !accessorInterceptsBase(accessorNames(methods.keys()), base)
          ? construction(base)
          : null;
      const sealedPrefix = baseConstruction
        ? constructionPrefix(
            decl,
            baseConstruction,
            (name) => !hasAccessor(name) && !methods.has(name) && !lowerer.findMethodOn(base, name),
          )
        : null;
      if (ctor?.body) {
        for (const stmt of ctor.body.statements.nodes) {
          const lhs =
            ts.isExpressionStatement(stmt) &&
            ts.isBinaryExpression(stmt.expression) &&
            stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
              ? stmt.expression.left
              : null;
          if (
            lhs &&
            ts.isPropertyAccessExpression(lhs) &&
            lhs.expression.kind === ts.SyntaxKind.ThisKeyword
          ) {
            const assign = lhs;
            const name = assign.name.text;
            if (errorRooted && name === "cause") continue;
            // Later assignments to an already-declared field (own or
            // inherited) are writes, not declarations.
            if (fields.has(name) || hasAccessor(name) || builtinBaseDeclares(name)) continue;
            if (methods.has(name) || lowerer.findMethodOn(base, name)) {
              // An own JS callable shadows its prototype declaration.
              // Keep the method in the prototype and store the assigned
              // value in the instance property bag.
              lowerer.noteMethodAccess(name, assign);
              continue;
            }
            const sym = lowerer.checker.getSymbolAtLocation(assign);
            const t = sym ? lowerer.checker.getTypeOfSymbol(sym) : undefined;
            const rhs = ((stmt as ts.ExpressionStatement).expression as ts.BinaryExpression).right;
            // Implicit-any fields (assigned from UNTYPED ctor params —
            // countdown.js's `this.limit = limit`) take the JS checked-
            // dynamic fallback like every JS binding: the slot holds a dyn
            // box, reads validate per use, writes convert in (dynFrom).
            // TS-annotated `unknown` fields keep their fence (KEEP NARROW
            // applies where an annotation could say better).
            let type = t ? (lowerer.mapTypeOf(t) ?? dynFallbackType(lowerer, assign, t)) : null;
            if (
              t &&
              (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0 &&
              isJsSourceFile(ts.getSourceFileOfNode(decl))
            )
              type = DYN;
            if (type) type = jsOpenObjectType(assign, type, lowerer.shapes, lowerer.unions);
            if (type?.kind === "dyn") {
              type = inferredEmptyCollectionFieldType(lowerer, decl, name, rhs) ?? type;
            }
            if (!type || type.kind === "void") lowerer.badType(assign, t ?? lowerer.typeOf(assign));
            type = jsFieldInitializerType(lowerer, type, rhs);
            // A JSDoc claim the BODY contradicts (`@type {Command}`
            // assigned `undefined` — the lazy-init idiom): the
            // representation follows the body — the field widens to the
            // undefined-armed union, so the declaring assignment and
            // every pre-init read carry Node's actual undefined.
            // Trust-but-verify: the claim does not narrow the runtime
            // value.
            {
              const rhsT = lowerer.typeOf(rhs);
              const assignsUndef = (rhsT.flags & ts.TypeFlags.Undefined) !== 0;
              const admitsUndef =
                type.kind === "dyn" ||
                isUnitType(type) ||
                (type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0);
              if (assignsUndef && !admitsUndef) {
                const widened = lowerer.withUndefinedArmOf(type);
                if (widened !== null) {
                  type = widened;
                  runtimeOptionalFields.add(name);
                }
              }
            }
            type = inheritedJsFieldType(lowerer, decl, name, type);
            // A JSDoc-typed field the program writes values outside the
            // annotation to holds them (analyzeJsWidenedFields). The scan
            // keys fields by their name, so ask for the property symbol the
            // same way.
            if (lowerer.jsFieldWidened(decl, name)) type = DYN;
            // super() can invoke a subclass setter or method before its
            // constructor assignments run. These slots start undefined.
            if (base && lowerer.dynConvertible(type) && !sealedPrefix?.created.has(name))
              type = DYN;
            fields.set(name, type);
            fieldOrder.push({ name, type, initializer: undefined });
            continue;
          }
          // `this[kLimit] = v` at the constructor's top level with a
          // STATICALLY-RESOLVABLE symbol key (classSymbolKeyOf's
          // contract — the countdown.js idiom): the key is a compile-time
          // identity, so the member is an ordinary hidden field of the
          // static layout under Node's inspect spelling; no runtime
          // symbol table exists. Its type is the checker's late-bound
          // property type, through the same JS checked-dynamic fallback
          // as named fields. Keys that DON'T resolve fall through to the
          // late-bound fence below.
          if (
            lhs &&
            ts.isElementAccessExpression(lhs) &&
            lhs.expression.kind === ts.SyntaxKind.ThisKeyword
          ) {
            const key = classSymbolKeyOf(lowerer, lhs.argumentExpression);
            const stringKey = lowerer.foldedStringKeyOf(lhs.argumentExpression);
            const fieldName = key?.fieldName ?? stringKey;
            if (fieldName === null) {
              if (lowerer.mapTypeOf(lowerer.typeOf(lhs.argumentExpression))?.kind === "symbol") {
                lowerer.unsupported(
                  "SC1090",
                  lhs,
                  "symbol-keyed class fields require a stable module-level key",
                );
              }
              continue;
            }
            if (!key && (fields.has(fieldName) || hasAccessor(fieldName))) continue;
            if (!key && (methods.has(fieldName) || lowerer.findMethodOn(base, fieldName))) {
              lowerer.noteMethodAccess(fieldName, lhs);
              continue;
            }
            // A key already declared (own or inherited) makes later
            // assignments writes, not declarations.
            if (key && symbolFields.has(key.identity)) continue;
            if (fields.has(fieldName)) {
              // Two DISTINCT Symbol(...) consts with one description in
              // one layout would need one printable name for two slots.
              lowerer.unsupported(
                "SC1090",
                lhs,
                `distinct symbol keys sharing the printable name '${symbolFieldDisplayName(fieldName)}' in one class`,
              );
            }
            const propSym = key
              ? key.sym === undefined
                ? undefined
                : lateBoundByKey.get(key.sym)
              : instType
                ? lowerer.checker.getPropertyOfType(instType, fieldName)
                : undefined;
            // tsgo does not synthesize the late-bound `__@name@id`
            // property for a JS `this[k] = v` declaration (the finding-5
            // family: no expando/late-bound synthesis in its stricter
            // CJS-JS modeling), so when the key found no property the
            // field's type comes from the SAME inference source 5.9.3's
            // property type did — the declaring assignment's RHS, widened.
            const rhs =
              ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)
                ? stmt.expression.right
                : undefined;
            const t = propSym
              ? lowerer.checker.getTypeOfSymbol(propSym)
              : rhs
                ? lowerer.checker.getBaseTypeOfLiteralType(lowerer.checker.getTypeAtLocation(rhs))
                : undefined;
            let type = t ? (lowerer.mapTypeOf(t) ?? dynFallbackType(lowerer, lhs, t)) : null;
            // The named-field rule, for the bracket spelling: a JS field
            // the checker infers as a bare unit (the declaring assignment
            // is the only one it sees) takes the checked-dynamic fallback
            // like every other JS binding, so the slot holds Node's
            // undefined and later writes convert in.
            if (
              t &&
              (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0 &&
              isJsSourceFile(ts.getSourceFileOfNode(decl))
            )
              type = DYN;
            if (type) type = jsOpenObjectType(lhs, type, lowerer.shapes, lowerer.unions);
            if (!type || type.kind === "void") lowerer.badType(lhs, t ?? lowerer.typeOf(lhs));
            // The named-field trust-but-verify rule, for the bracket spelling:
            // a declaring assignment whose RHS says `undefined` (the
            // lazy-init `this["~x"] = void 0`) makes the field hold
            // undefined until a later write, so the inferred type widens to
            // the undefined-armed union.
            {
              const rhsT = rhs ? lowerer.typeOf(rhs) : undefined;
              const assignsUndef =
                rhsT !== undefined && (rhsT.flags & ts.TypeFlags.Undefined) !== 0;
              const admitsUndef =
                type.kind === "dyn" ||
                isUnitType(type) ||
                (type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0);
              if (assignsUndef && !admitsUndef) {
                const widened = lowerer.withUndefinedArmOf(type);
                if (widened !== null) {
                  type = widened;
                  runtimeOptionalFields.add(fieldName);
                }
              }
            }
            type = inheritedJsFieldType(lowerer, decl, fieldName, type);
            if (base && lowerer.dynConvertible(type)) type = DYN;
            fields.set(fieldName, type);
            if (key) symbolFields.set(key.identity, fieldName);
            fieldOrder.push({ name: fieldName, type, initializer: undefined });
          }
        }
      }
      // Every OTHER inferred instance property — assigned only in
      // methods, only in conditional constructor positions, or via
      // computed keys — is undefined until its first write, which these
      // static layouts cannot represent. Named fence, at the first
      // assignment site.
      for (const p of instType ? lowerer.checker.getPropertiesOfType(instType) : []) {
        if (errorRooted && ts.symbolName(p) === "cause") continue;
        if (fields.has(ts.symbolName(p)) || methods.has(ts.symbolName(p))) continue;
        if (hasAccessor(ts.symbolName(p))) continue;
        if (builtinBaseDeclares(ts.symbolName(p))) continue;
        if (
          base &&
          (base.fields.has(ts.symbolName(p)) || lowerer.findMethodOn(base, ts.symbolName(p)))
        )
          continue;
        const site = p.declarations.find(
          (d) =>
            ts.isPropertyAccessExpression(d) ||
            ts.isBinaryExpression(d) ||
            ts.isElementAccessExpression(d),
        );
        if (!site) continue;
        // Late-bound properties: the ones the scan above collected are
        // real fields under their printable names — skip. The rest keep
        // a fence that names the supported form: keys that are runtime
        // identities (symbol parameters, mutable bindings, computed
        // descriptions) or assignments outside the constructor's top
        // level.
        if (ts.symbolName(p).startsWith("__@")) {
          const keySym = lateBoundKeySymOf(lowerer, p);
          const key = keySym ? classSymbolKeyOfSymbol(lowerer, keySym) : null;
          if (key && symbolFields.has(key.identity)) continue;
          lowerer.unsupported(
            "SC1090",
            site,
            "symbol-keyed class fields outside the supported form (a stable module-level literal Symbol()/Symbol.for() key, assigned unconditionally at the top of the constructor)",
          );
        }
        // JS classes: a property first assigned in a method or a
        // conditional constructor position holds `undefined` until the
        // write runs — exactly representable as the undefined-armed
        // union of the inferred property type, so the field COLLECTS
        // (pre-write reads answer undefined, like Node) instead of
        // poisoning the class (commander's `this.required` switch
        // assignment, `this.runningCommand` method assignment).
        // Unmappable inferences and arm-less kinds keep the fence.
        // TypeScript classes keep the compile-time fence too: an annotated
        // program can spell `T | undefined` itself.
        if (isJsSourceFile(ts.getSourceFileOfNode(decl))) {
          const original = undefArmedFieldType(lowerer, p);
          const armed =
            original === null
              ? null
              : inheritedJsFieldType(lowerer, decl, ts.symbolName(p), original);
          if (armed !== null) {
            // Unknown JS properties use the instance bag: they do not
            // exist until assigned, and a subclass may declare the same
            // name as an ordinary layout field.
            if (armed.kind === "dyn") continue;
            fields.set(ts.symbolName(p), armed);
            fieldOrder.push({
              name: ts.symbolName(p),
              type: armed,
              initializer: undefined,
              deferredCreation: true,
            });
            continue;
          }
        }
        lowerer.unsupported(
          "SC1090",
          site,
          `fields assigned outside the constructor's top level ('this.${ts.symbolName(p)}' would be undefined until the first assignment runs — assign it unconditionally at the top of the constructor)`,
        );
      }
    }

    if (isJsSourceFile(ts.getSourceFileOfNode(decl))) {
      widenJsFieldsForUndefinedWrites(lowerer, decl, fields, fieldOrder, runtimeOptionalFields);
      // A slot an inherited bare redeclaration widened (a descendant
      // defines the field as undefined at its own position) holds undefined
      // at run time; this class's own reads of it must keep the stored
      // union, like the local widenings above. A method returning the field
      // then crosses as a checked value instead of converting the slot's
      // undefined to its inferred stem and aborting.
      for (const [name, t] of fields) {
        if (t.kind === "union" && lowerer.armTag(t.unionId, UNDEFINED_T) >= 0)
          runtimeOptionalFields.add(name);
      }
      // The member loop above ran before the constructor scan settled the
      // field slots, so a method returning a runtime-optional field (`return
      // this.ready` after `this.ready = void 0`) still carries the checker's
      // stem as its result. Retry now: the slot may hold the undefined the
      // inference does not name, so the result crosses as a checked value.
      for (const member of decl.members.nodes) {
        if (!ts.isMethodDeclaration(member) || !member.body) continue;
        const mName = classMemberNameOf(lowerer, member.name);
        const sig = mName === null ? undefined : methods.get(mName);
        if (!sig || sig.gen !== undefined || sig.ret.kind === "dyn" || sig.ret.kind === "void")
          continue;
        // An override keeps the inherited ABI (the slot's return type); its
        // returns convert into that type at the return statement.
        if (mName !== null && lowerer.findMethodOn(base, mName)) continue;
        const fieldRet = sig.ret.kind === "promise" ? sig.ret.inner : sig.ret;
        if (!returnsWidenedJsField(lowerer, decl, member, fields, fieldRet, runtimeOptionalFields))
          continue;
        sig.ret = sig.ret.kind === "promise" ? { ...sig.ret, inner: DYN } : DYN;
      }
    }

    // Second refinement chance, OWN symbol slots: the member loop ran
    // before the constructor scan declared this class's own symbol-keyed
    // fields, so methods returning those slots (1731's `extra()` —
    // `return this[kExtra]`) retry here with the layout complete.
    for (const [mName, node] of dynRetMethods) {
      const sig = methods.get(mName);
      if (!sig || sig.ret.kind !== "dyn") continue;
      const refined = symbolSlotReturnType(lowerer, node, symbolFields, fields);
      if (refined) sig.ret = refined;
    }

    // The mixin FORWARDING constructor — `constructor(...args: any[]) {
    // super(...args); … }`: under monomorphization the base's signature
    // is known, so the instantiation's ABI IS the base's — synthetic
    // params forward to super unchanged (defaults apply in the base's
    // own prologue, exactly JS's raw-argument forwarding) and the rest
    // parameter never materializes. A rest constructor in a mixin that
    // is NOT the pure forwarding shape has no static story — named
    // fence, never a mis-typed array.
    const mixinForwarding =
      mixin !== undefined && ctor !== null && mixinForwardingCtor(lowerer, ctor);
    if (mixin && ctor && !mixinForwarding && ctor.parameters.nodes.some((p) => p.dotDotDotToken)) {
      lowerer.unsupported(
        "SC1090",
        ctor.parameters.nodes.find((p) => p.dotDotDotToken)!,
        "mixin constructors whose rest parameter does anything but forward (`super(...args)` as the first statement is the compiled shape)",
      );
    }
    // A body-less constructor is an overload signature only while an
    // implementation follows it. An AMBIENT class (`declare class`) has no
    // implementation at all, so its constructor declarations ARE the
    // published signature — the one tsc checked every call site against —
    // and the last of them supplies the ABI.
    const ambientCtor =
      ctor === null && (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0
        ? (decl.members.nodes.filter(ts.isConstructorDeclaration).at(-1) ?? null)
        : null;
    const abiCtor = ctor ?? ambientCtor;
    // Constructor omitted on a derived class: it inherits the base's
    // (tsc types `new Derived(...)` against the inherited signature; the
    // synthesized constructor forwards the same params to super).
    const ctorParams: ParamShape[] =
      abiCtor && !mixinForwarding
        ? lowerer.paramShapes(abiCtor.parameters.nodes)
        : (base?.ctorParams ??
          (callableBase || extendsDate || extendsArray ? [{ type: DYN, mode: "dynRest" }] : []));
    // A constructor that reads its actual argument list receives it: every
    // untyped constructor (JS arity) without a rest parameter, which already
    // owns that contract, and a typed one whose callers can pass a different
    // number of arguments than the declaration names (an optional, defaulted
    // or rest parameter, where a fixed-arity signature folds
    // `arguments.length` to a constant). A typed rest array holds only the
    // arguments after the named positions, so the array follows it.
    const ctorTyped = ctor !== null && !isJsSourceFile(ts.getSourceFileOfNode(ctor));
    if (
      ctor &&
      !mixinForwarding &&
      (ctorTyped
        ? ctor.parameters.nodes.some(
            (param) => param.questionToken || param.initializer || param.dotDotDotToken,
          )
        : !ctorParams.some((shape) => shape.mode === "rest" || shape.mode === "dynRest")) &&
      bodyReadsArguments(ctor)
    ) {
      ctorParams.push({ type: DYN, mode: "arguments" });
    }
    // Construction of a fenced class throws, so the body never runs, but the
    // call site still evaluates every argument Node would, in order, and Node
    // passes the surplus ones a parameterless constructor receives (the
    // synthesized `constructor(...args) { super(...args) }`). The variadic
    // dynamic pack carries them: the call site evaluates and packs them
    // before the refusal throws.
    if (
      fencedConstruction !== undefined &&
      !ctorParams.some(
        (shape) => shape.mode === "rest" || shape.mode === "dynRest" || shape.mode === "arguments",
      )
    )
      ctorParams.push({ type: DYN, mode: "dynRest" });

    // A static `Symbol.hasInstance` member of a class that otherwise keeps
    // its statics in module storage: the hook only exists if the CLASS
    // VALUE carries it, so the member joins the runtime property table
    // (initializeRuntimeStatics). Only the hook members are added; every
    // other static keeps its current representation.
    for (const member of hasInstanceHooks) {
      if (!runtimeStatics.includes(member)) runtimeStatics.push(member);
    }
    const info: ClassInfo = {
      ...(hasInstanceHooks.length ? { hasInstanceHook: true as const } : {}),
      ...(reflectsStatics ? { reflectiveStatics: true as const } : {}),
      ...(runtimeStatics.length || tableStatics ? { runtimeStatics } : {}),
      ...(runtimePrototypeMembers.length ? { runtimePrototypeMembers } : {}),
      def: {
        name: className,
        // The JS-observable .name (the class object's name string and
        // what `C.name` folds to): the declared name, or NamedEvaluation's
        // answer for class expressions ("" when truly anonymous). An
        // INSTANTIATION prints its family's name — JS has one `Box`.
        jsName: jsNameOverride ?? decl.name?.text ?? "",
        ...(base ? { base: base.def.name } : {}),
        ...(decl.members.nodes.some(
          (member) =>
            ts.isPropertyDeclaration(member) &&
            !ts.isPrivateIdentifier(member.name) &&
            member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.StaticKeyword),
        )
          ? { ownStaticFields: true as const }
          : {}),
        jsLength:
          abiCtor?.parameters?.nodes.findIndex(
            (parameter) => parameter.initializer || parameter.dotDotDotToken,
          ) === -1
            ? abiCtor.parameters.nodes.length
            : Math.max(
                0,
                abiCtor?.parameters?.nodes.findIndex(
                  (parameter) => parameter.initializer || parameter.dotDotDotToken,
                ) ?? 0,
              ),
        // Layout order: the base chain's fields as an IDENTICAL prefix,
        // then this class's own — what makes an upcast a reinterpret.
        // Redeclared INHERITED fields contribute no slot (their
        // initializers assign the prefix slot).
        fields: [
          ...(extendsDate ? [{ name: DATE_TIME_FIELD, type: DATE_T }] : []),
          ...(base?.def.fields ?? []),
          ...fieldOrder
            .filter((f) => f.redeclared !== true)
            .map((f) => ({ name: f.name, type: f.type })),
        ],
        ...(methods.size > 0 ? { methods: [...methods.keys()] } : {}),
        ...((): { prototypeNames?: string[] } => {
          const names = classPrototypeNames(decl);
          // A [util.inspect.custom] method, by its reserved slot name: the
          // checked-dynamic inspect walk refuses instances that have one.
          if (methods.has(INSPECT_CUSTOM_MEMBER)) names.push(INSPECT_CUSTOM_MEMBER);
          return names.length > 0 ? { prototypeNames: names } : {};
        })(),
        ...(abstractClass ? { abstract: true as const } : {}),
        ...((): { abstractMethods?: string[] } => {
          const am = [...methods.entries()].filter(([, s]) => s.abstract === true).map(([n]) => n);
          return am.length > 0 ? { abstractMethods: am } : {};
        })(),
        ...(inst ? { genericOf: inst.family.def.name } : {}),
        ...(extendsArray
          ? {
              arrayElem: extendsArray.elem,
              arrayFields: `%${className}.arrayFields`,
              arraySpecies: `%${className}.species`,
            }
          : {}),
        loc: locOf(decl),
      },
      fields,
      fieldOrder,
      ...(runtimeOptionalFields.size > 0 ? { runtimeOptionalFields } : {}),
      ...(erasedFields.size > 0 ? { erasedFields } : {}),
      methods,
      ...(methodEntryFences.size > 0 ? { methodEntryFences } : {}),
      ...(refusedMembers.size > 0 ? { refusedMembers } : {}),
      ...(refusedStatics.size > 0 ? { refusedStatics } : {}),
      ...(returnAdapters.size > 0 ? { returnAdapters } : {}),
      decl,
      ...(emitOverride !== undefined ? { emitOverride } : {}),
      ctor,
      ctorParams,
      ...(fencedConstruction !== undefined ? { fencedConstruction } : {}),
      ...(fencedBaseValue !== undefined ? { fencedBaseValue } : {}),
      ...(paramProps.length > 0 ? { paramProps } : {}),
      base,
      ...(genericBase ? { genericBase } : {}),
      ...(callableBase ? { callableBase } : {}),
      ...(extendsDate ? { extendsDate: true as const } : {}),
      ...(extendsArray ? { extendsArray } : {}),
      ...(factoryBaseExpression ? { factoryBaseExpression } : {}),
      subclasses: [],
      throwingSetters,
      staticFields,
      ...(staticMethods.size > 0 ? { staticMethods } : {}),
      ...(declaredStatics.size > 0 ? { declaredStatics } : {}),
      ...(staticBlocks.length > 0 ? { staticBlocks } : {}),
      ...(symbolFields.size > 0 ? { symbolFields } : {}),
      ...(symbolMethods.size > 0 ? { symbolMethods } : {}),
      ...(classDecoratorNodes.length > 0
        ? {
            classDecorators: {
              nodes: classDecoratorNodes,
              ...(legacyDecorators ? { legacy: true as const } : {}),
            },
          }
        : {}),
      ...(legacyMembers.length > 0 ? { legacyMemberDecorations: legacyMembers } : {}),
      ...(legacyCtorParameters.length > 0
        ? { legacyConstructorDecorations: legacyCtorParameters }
        : {}),
      ...(deferredInitFields.size > 0 ? { deferredInitFields } : {}),
      ...(escape.escapes ? { constructionEscapes: true as const } : {}),
    };
    let root: ClassInfo | null = info;
    while (root?.base) root = root.base;
    if (root !== info && root?.def.name === "%Error") {
      const after = errorNameAfterField(info, errorViewFields(info.def.fields));
      if (after !== undefined) info.def.errorNameAfter = after;
    }
    // GENERIC members get their declaring-class backlink now that the
    // info exists (instance lowering reads it for `this` typing and the
    // generic-class binding merge).
    if (genericMethods.size > 0) {
      for (const gm of genericMethods.values()) gm.member = { cls: info, kind: "method" };
      info.genericMethods = genericMethods;
    }
    if (genericStatics.size > 0) {
      for (const gs of genericStatics.values()) gs.member = { cls: info, kind: "static" };
      info.genericStatics = genericStatics;
    }
    if (inst) {
      info.genericInstance = {
        path: inst.path,
        family: inst.family,
        bindings: inst.bindings,
        tsBindings: inst.tsBindings,
        typeArgsText: inst.typeArgsText,
        ordinal: inst.ordinal,
      };
    }
    if (mixin) {
      info.mixinInstance = {
        call: mixin.call,
        bindings: mixin.bindings,
        context: mixin.context,
        ordinal: mixin.ordinal,
        ...(mixinForwarding ? { forwardingCtor: true } : {}),
      };
    }
    if (familyMode) {
      const typeParams: ts.Symbol[] = [];
      for (const tp of decl.typeParameters.nodes) {
        const sym = lowerer.checker.getSymbolAtLocation(tp.name);
        if (!sym) lowerer.unsupported("SC1090", tp, "this type parameter form");
        typeParams.push(sym);
      }
      info.generic = {
        decl: decl as ts.ClassDeclaration,
        baseName: decl.name?.text ?? "%anon",
        typeParams,
        family: info,
        instances: new Map(),
      };
      lowerer.genericClassByDecl.set(decl, info.generic);
    }
    if (base) {
      base.subclasses.push(info);
      lowerer.subclassLinks++;
    }
    lowerer.classes.set(className, info);
    if (computedBase && !perEvaluationClass(decl)) {
      info.def.baseValueGlobal = `%g.${className}.computedBase`;
      lowerer.globalsList.push({
        id: info.def.baseValueGlobal,
        name: `${className} base`,
        type: computedBase.value.type,
        mutable: false,
      });
    }
    if (factoryBaseExpression && !perEvaluationClass(decl)) {
      info.def.baseValueGlobal = `%g.${className}.computedBase`;
      lowerer.globalsList.push({
        id: info.def.baseValueGlobal,
        name: `${className} base`,
        type: { kind: "classval", className: base!.def.name },
        mutable: false,
      });
    }
    if (callableBase && !perEvaluationClass(decl)) {
      lowerer.globalsList.push(
        { id: callableBase.constructorId, name: `${className} base`, type: DYN, mutable: false },
        {
          id: callableBase.prototypeId,
          name: `${className} base prototype`,
          type: DYN,
          mutable: false,
        },
      );
    }
    // A NAMED class binds its name (declarations in their scope, class
    // expressions inside their own bodies — tsc resolves both to this
    // symbol); a nameless default-export declaration binds its module's
    // default-export symbol; anonymous expressions have nothing to bind.
    // Instantiations bind nothing — the FAMILY owns the symbol. A mixin
    // instantiation binds nothing either: the inner class's name would
    // alias EVERY instantiation (self-references by name inside mixin
    // classes fence at their use sites).
    const classSymbol =
      inst || mixin
        ? undefined
        : decl.name
          ? lowerer.checker.getSymbolAtLocation(decl.name)
          : ts.isClassDeclaration(decl)
            ? declSymbolOf(lowerer, decl)
            : undefined;
    if (classSymbol) lowerer.classBySymbol.set(classSymbol, info);
    // Static-field storage registers with the module's globals only
    // once the whole shape collected (a poisoned class never leaves a
    // half-registered global behind).
    for (const f of staticFields) {
      lowerer.globalsList.push({
        id: f.globalId,
        name: `${info.def.jsName ?? className}.${f.name}`,
        type: f.type,
        mutable: !f.readonly,
      });
    }
  }
}

/** The ERASED instantiation of a generic class: every one of its own type
 * parameters bound to the checked-dynamic value, the class JavaScript runs
 * for any type arguments (erasedGenericInstance is the same for generic
 * functions). A generic class taken as a value (`{ Box }`, `readonly
 * CustomEvent = CustomEvent`) is this class, and so is its static side
 * `typeof Box`: a `new` through the value that infers nothing binds an
 * unconstrained parameter to `unknown` (or an `any` default), which is the
 * same instantiation. */
export function erasedGenericClassType(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
): IrType | null {
  const symbol = decl.name ? lowerer.checker.getSymbolAtLocation(decl.name) : undefined;
  const declared = symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : undefined;
  if (!declared) return null;
  const own = new Set(
    (decl.typeParameters?.nodes ?? []).map((tp) => lowerer.checker.getSymbolAtLocation(tp.name)),
  );
  const erased = genericClassInstanceType(lowerer, decl, declared, (type) =>
    (type.flags & ts.TypeFlags.TypeParameter) !== 0 && own.has(type.getSymbol())
      ? DYN
      : lowerer.mapTypeOf(type),
  );
  if (erased?.kind === "object") lowerer.erasedGenericClasses.set(erased.className, decl);
  return erased;
}

/** Every registered instantiation of the generic family whose erased
 * instantiation is `className`, or null when `className` is not one. */
export function erasedGenericFamily(lowerer: Lowerer, className: string): ClassInfo[] | null {
  const decl = lowerer.erasedGenericClasses.get(className);
  const family = decl ? lowerer.genericClassByDecl.get(decl) : undefined;
  if (!family) return null;
  const members: ClassInfo[] = [];
  for (const instance of family.instances.values()) {
    if (instance.poisoned) continue;
    const info = instance.info ?? lowerer.classes.get(instance.name);
    if (info) members.push(info);
  }
  return members;
}

/** mapType's generic-class hook: the INSTANTIATION a concrete type
 * reference (`Box<number>`) names — registered on first demand. The
 * instance's NAME reserves its key before the shape collects, so
 * self-referential layouts (`next: Box<T> | null`) re-enter here and
 * take the name without recursing; a poisoned collection (a field type
 * with no lowering under these bindings — the diagnostic carries the
 * instantiation context) leaves the entry poisoned and the type
 * unmapped, the fenced-JS-class story. Null answers (unmappable type
 * arguments, the instance cap, an uncollected family) make the whole
 * reference unmappable — per-site diagnostics own the fence. `heritage`
 * marks a base-class reference, where an `any` argument names the
 * instance whose parameter slots are the checked dynamic value (see the
 * argument loop). */
export function genericClassInstanceType(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
  ref: ts.Type,
  mapArgument?: (type: ts.Type) => IrType | null,
  heritage?: boolean,
): IrType | null {
  let gci = lowerer.genericClassByDecl.get(decl);
  if (!gci && ts.isClassDeclaration(decl)) {
    // A method signature can reference a generic class declared later in
    // the same module. Resolve its family now rather than freezing the
    // signature at the erased family layout for the rest of the build.
    lowerer.collectClassShape(decl);
    gci = lowerer.genericClassByDecl.get(decl);
  }
  if (!gci) {
    // The family never collected (a deferred/poisoned declaration): the
    // pre-generics answer — the class's own name, unregistered, so dead
    // storage prunes (typeNamesUnregisteredClass) and live references
    // flush the declaration's deferred diagnostics (moduleArtifacts /
    // the validator backstop). Exactly the fenced-class story.
    return { kind: "object", className: lowerer.classNamer(decl) };
  }
  // A degenerate reference collapses to the FAMILY's object type instead
  // of going unmapped: `Box<any>` under a static build, wilder arguments
  // no instantiation can carry (`X<<T>() => T>`), and the instance cap.
  // The family is nominal Box-ness with only the INHERITED layout: no
  // value can be CONSTRUCTED at such a type (construction resolves
  // instantiations and fences), real instantiations may UPCAST into its
  // slots (the ancestor rule — `let b: Box<any> = new Box(1)`), interval
  // instanceof answers for the whole family, inherited concrete fields
  // read through the shared prefix, and every per-instantiation member
  // keeps a named per-site fence.
  const familyT: IrType = { kind: "object", className: gci.family.def.name };
  // The checker appends `this` (and outer type parameters) to
  // getTypeArguments — only the declaration's own count participates.
  const args = lowerer.checker
    .getTypeArguments(ref as ts.TypeReference)
    .slice(0, gci.typeParams.length);
  const mapped: IrType[] = [];
  /** The checker type of each type parameter's argument, index-aligned with
   * `gci.typeParams`. A parameter whose checker type is unknown here gets
   * `undefined`: the self-reference below has one only for the parameters
   * the members bind (literal-sensitive ones). */
  const tsArgs: (ts.Type | undefined)[] = [];
  if (args.length === gci.typeParams.length) {
    for (const a of args) {
      tsArgs.push(lowerer.typeParamTsResolver(a) ?? a);
      const m = lowerer.mapTypeOf(a, mapArgument);
      if (!m || m.kind === "void") {
        // An `any` argument of a HERITAGE reference names a concrete
        // instantiation: the base's layout is what the subclass embeds,
        // and `any` is a type argument the checker admits every value
        // for, so each of its parameter slots is the checked dynamic
        // value. That is the shape a generated subclass spells
        // (`class Todo extends Component` over a `[Props = any]`
        // template, or the written `Base<any>`), which lowering would
        // otherwise answer with the family and refuse.
        // An UNBOUND type parameter argument (`Box<T>` outside any
        // instantiation) stays honestly unmapped — nothing concrete is
        // being named; everything else degrades to the family.
        if (a.flags & ts.TypeFlags.TypeParameter) return null;
        if (heritage && a.flags & ts.TypeFlags.Any) {
          mapped.push(DYN);
          continue;
        }
        return familyT;
      }
      mapped.push(m);
    }
  } else {
    // No argument list — the `this` TYPE inside the generic class's own
    // body (`this.v = v` types the receiver as `this`, not a reference).
    // Inside an instantiation the CURRENT bindings are the arguments;
    // anywhere else the reference is honestly unmappable.
    // The current instance's bindings ARE the arguments: the mapping
    // belongs to that instance.
    noteScopeSensitiveMapping();
    for (const tp of gci.typeParams) {
      const b = lowerer.typeParamBindings?.get(tp);
      if (!b) return null;
      mapped.push(b);
      // Push for every parameter so an index still names its own type
      // parameter. The members bind only literal-sensitive parameters,
      // and their checker types are the ones the key needs: dropping them
      // (or shifting the array) would name a second instance for `this`.
      tsArgs.push(lowerer.typeParamTsBindings?.get(tp));
    }
  }
  // A type parameter that a conditional type in the class depends on
  // (`K extends "required" ? T : T | undefined`) is bound to its checker
  // type for the members, and that type keys the instance: mapType alone
  // widens a literal, so Field<string, "required"> and Field<string,
  // "optional"> would otherwise share one layout. The other parameters get
  // no checker binding, so nothing in the members depends on a literal
  // the key does not carry.
  //
  // A parameter is keyed by its checker type whenever this reference knows
  // one. A reference with an argument list knows every argument; the
  // `this` reference inside the body knows the bound ones, which are the
  // same checker types the instantiation was created from. Requiring the
  // whole argument list here did neither: it dropped the bound types of a
  // partially bound parameter list, so `this` keyed (and named) a second
  // instance of the very instantiation being collected.
  gci.literalSensitive ??= literalSensitiveTypeParams(lowerer, gci);
  const sensitive = (i: number): boolean =>
    gci.literalSensitive!.has(gci.typeParams[i]!) && tsArgs[i] !== undefined;
  const checkerKey = gci.typeParams
    .map((_, i) => (sensitive(i) ? `#${tsArgs[i]!.id}` : "*"))
    .join(",");
  const key =
    mapped.map(typeKey).join(",") + (gci.literalSensitive.size > 0 ? `@${checkerKey}` : "");
  const literalText = (i: number): string | null => {
    const arg = sensitive(i) ? tsArgs[i] : undefined;
    if (arg?.isStringLiteralType()) return JSON.stringify(arg.value);
    if (arg?.isNumberLiteralType()) return String(arg.value);
    if (arg && arg.flags & ts.TypeFlags.BooleanLiteral) return lowerer.checker.typeToString(arg);
    return null;
  };
  const existing = gci.instances.get(key);
  if (existing) {
    if (existing.info) lowerer.noteGenericClassInstanceDemand(existing.info);
    return existing.poisoned ? null : { kind: "object", className: existing.name };
  }
  // Recursive class fields and queued member bodies share the function
  // demand budget. Independent uses do not limit the family size.
  const path = extendInstantiationPath(lowerer.genericInstantiationPath, decl);
  if (!path) {
    lowerer.unsupported(
      "SC1090",
      decl,
      `unbounded generic class instantiation ('${gci.baseName}' exceeded ${MAX_INSTANTIATION_RECURSION} recursive specializations on one demand path)`,
    );
  }
  const ordinal = gci.instances.size;
  // The name does not take the checker type ids of the key: a literal
  // argument is named by its text, another checker type by its
  // description. Two keys that still describe alike number the later one.
  const nameKey =
    mapped.map(typeKey).join(",") +
    (gci.literalSensitive.size > 0
      ? `@${gci.typeParams
          .map((_, i) =>
            sensitive(i)
              ? (literalText(i) ?? checkerTypeDescription(tsArgs[i]!, lowerer.typeCtx))
              : "*",
          )
          .join(",")}`
      : "");
  const prefix = `${gci.family.def.name}%`;
  // Instances are only added, so the names they take and the ordinal each
  // name key's search ended at are kept with the family: a family with many
  // alike-described instances probes each ordinal once, not once per
  // instance.
  const taken = (gci.instanceNames ??= new Set(
    [...gci.instances.values()].map((instance) => instance.name),
  ));
  const ordinals = (gci.nameOrdinals ??= new Map());
  let n = ordinals.get(nameKey) ?? 0;
  let name = keyedHelperName(lowerer, prefix, n === 0 ? nameKey : `${nameKey}#${n}`, "");
  while (taken.has(name)) name = keyedHelperName(lowerer, prefix, `${nameKey}#${++n}`, "");
  ordinals.set(nameKey, n + 1);
  taken.add(name);
  const entry: { name: string; info: ClassInfo | null; poisoned?: boolean } = { name, info: null };
  gci.instances.set(key, entry);
  const bindings = new Map<ts.Symbol, IrType>();
  gci.typeParams.forEach((tp, i) => bindings.set(tp, mapped[i]!));
  const tsBindings = new Map<ts.Symbol, ts.Type>();
  gci.typeParams.forEach((tp, i) => {
    if (sensitive(i)) tsBindings.set(tp, tsArgs[i]!);
  });
  const rendered = mapped.map((m, i) => literalText(i) ?? lowerer.fmt(m)).join(", ");
  const typeArgsText = `<${rendered.length > 80 ? rendered.slice(0, 77) + "..." : rendered}>`;
  const prevBindings = lowerer.typeParamBindings;
  const prevTsBindings = lowerer.typeParamTsBindings;
  const prevContext = lowerer.instantiationContext;
  const previousPath = lowerer.genericInstantiationPath;
  lowerer.genericInstantiationPath = path;
  lowerer.typeParamBindings = bindings;
  lowerer.typeParamTsBindings = tsBindings;
  lowerer.instantiationContext = `instantiating class '${gci.baseName}' with ${typeArgsText}`;
  try {
    lowerer.collectClassShapeInner(decl, undefined, {
      path,
      family: gci.family,
      name,
      bindings,
      tsBindings,
      typeArgsText,
      ordinal,
    });
  } catch (e) {
    // Collection fenced under THESE bindings: the diagnostic (with the
    // instantiation context) is recorded; the type stays unmapped.
    if (!(e instanceof PoisonError)) throw e;
    entry.poisoned = true;
    return null;
  } finally {
    lowerer.typeParamBindings = prevBindings;
    lowerer.typeParamTsBindings = prevTsBindings;
    lowerer.instantiationContext = prevContext;
    lowerer.genericInstantiationPath = previousPath;
  }
  const info = lowerer.classes.get(name);
  if (!info) {
    entry.poisoned = true;
    return null;
  }
  entry.info = info;
  lowerer.genericClassInstances.push(info);
  lowerer.noteGenericClassInstanceDemand(info);
  lowerer.onLateClassCollected?.(info);
  return { kind: "object", className: name };
}

/** The class's type parameters that a conditional type inside it depends
 * on: the parameters named within a type node that is a conditional type
 * or reaches one through the type aliases and interfaces it refers to
 * (`get(): Value<T, K>` with `type Value<T, K> = K extends "required" ? T
 * : T | undefined`, also when the alias wraps the conditional in a union
 * or another alias). Their arguments pick the conditional's branch. */
function literalSensitiveTypeParams(lowerer: Lowerer, gci: GenericClassInfo): Set<ts.Symbol> {
  const params = new Set(gci.typeParams);
  const found = new Set<ts.Symbol>();
  const reaches = new Map<ts.Symbol, boolean>();
  const declarationsReach = (symbol: ts.Symbol): boolean => {
    const target =
      symbol.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
    const known = reaches.get(target);
    if (known !== undefined) return known;
    reaches.set(target, false); // a recursive alias reaches through its other parts
    const result = target.declarations.some((d) =>
      ts.isTypeAliasDeclaration(d)
        ? reachesConditional(d.type)
        : ts.isInterfaceDeclaration(d)
          ? d.members.nodes.some(reachesConditional)
          : false,
    );
    reaches.set(target, result);
    return result;
  };
  const reachesConditional = (node: ts.Node): boolean => {
    if (ts.isConditionalTypeNode(node)) return true;
    if (ts.isTypeReferenceNode(node)) {
      const name = ts.isIdentifier(node.typeName) ? node.typeName : node.typeName.right;
      const symbol = lowerer.checker.getSymbolAtLocation(name);
      if (symbol && !params.has(symbol) && declarationsReach(symbol)) return true;
    }
    let found = false;
    ts.forEachChild(node, (child) => {
      if (!found && reachesConditional(child)) found = true;
    });
    return found;
  };
  const collect = (node: ts.Node): void => {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const symbol = lowerer.checker.getSymbolAtLocation(node.typeName);
      if (symbol && params.has(symbol)) found.add(symbol);
    }
    ts.forEachChild(node, collect);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) && reachesConditional(node)) {
      collect(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  for (const member of gci.decl.members.nodes) visit(member);
  return found;
}

/** Runs a member-lowering thunk under an INSTANTIATION's type-parameter
 * bindings (the generic-fn typeParamResolver mechanism) — the checker
 * keeps reporting the unsubstituted `T`s inside the shared body AST.
 * Coverage counts a generic class's statements once: only the FIRST
 * instantiation contributes (the lowerGenericInstance rule). A no-op
 * for ordinary classes. */
function withInstanceBindings<T>(lowerer: Lowerer, info: ClassInfo, fn: () => T): T {
  const gi = info.genericInstance;
  if (!gi) {
    // MIXIN instantiations ride the same mechanism: T (the base
    // parameter's type parameter) resolves to the argument's classval,
    // fences carry the instantiation context, and only the first
    // instantiation of a mixin's class counts toward coverage.
    const mi = info.mixinInstance;
    if (!mi) return fn();
    const prevBindings = lowerer.typeParamBindings;
    const prevContext = lowerer.instantiationContext;
    const prevSuppress = lowerer.suppressStats;
    const prevMixinCtx = lowerer.mixinTypeContext;
    lowerer.typeParamBindings = mi.bindings;
    lowerer.instantiationContext = mi.context;
    lowerer.suppressStats = prevSuppress || mi.ordinal > 0;
    lowerer.mixinTypeContext = { classNode: info.decl!, className: info.def.name };
    try {
      return fn();
    } finally {
      lowerer.typeParamBindings = prevBindings;
      lowerer.instantiationContext = prevContext;
      lowerer.suppressStats = prevSuppress;
      lowerer.mixinTypeContext = prevMixinCtx;
    }
  }
  const prevBindings = lowerer.typeParamBindings;
  const prevTsBindings = lowerer.typeParamTsBindings;
  const prevContext = lowerer.instantiationContext;
  const prevSuppress = lowerer.suppressStats;
  const previousPath = lowerer.genericInstantiationPath;
  lowerer.genericInstantiationPath = gi.path;
  lowerer.typeParamBindings = gi.bindings;
  lowerer.typeParamTsBindings = gi.tsBindings;
  lowerer.instantiationContext = `instantiating class '${gi.family.generic?.baseName ?? info.def.jsName ?? ""}' with ${gi.typeArgsText}`;
  lowerer.suppressStats = prevSuppress || gi.ordinal > 0;
  try {
    return fn();
  } finally {
    lowerer.typeParamBindings = prevBindings;
    lowerer.typeParamTsBindings = prevTsBindings;
    lowerer.instantiationContext = prevContext;
    lowerer.suppressStats = prevSuppress;
    lowerer.genericInstantiationPath = previousPath;
  }
}

/** The `%init` statements for one class's static readonly fields AND
 * static blocks, interleaved in member order — emitted at the class
 * statement's source position (see lowerFileInit's merge), exactly when
 * JS evaluates static initializers and blocks. Field failures poison per
 * field, like fieldInitStmts; a block lowers as the block statement it
 * is, so its statements poison individually inside lowerStmts. */
export function lowerStaticFieldInits(lowerer: Lowerer, info: ClassInfo): IrStmt[] {
  if (info.localClass) return [];
  // Mixin instantiations lower their initializers under the
  // instantiation's bindings/context (a no-op for everything else —
  // generic FAMILIES own their statics and carry no genericInstance).
  const diagsBefore = lowerer.diags.length;
  const sinkMark = lowerer.diagSinkMark();
  try {
    return withInstanceBindings(lowerer, info, () => lowerStaticFieldInitsInner(lowerer, info));
  } catch (error) {
    // Heritage and decorators run before the per-field recovery below.
    // Keep their refusal attached to the class declaration instead of
    // letting a poisoned initializer escape the module lowering pass.
    if (!(error instanceof PoisonError)) throw error;
    if (info.decl && isJsSourceFile(ts.getSourceFileOfNode(info.decl))) {
      const fence =
        lowerer.diagSink === null
          ? lowerer.deferToRuntimeFence(diagsBefore, info.decl, { kind: "statement" })
          : lowerer.capturedRuntimeFence(sinkMark, info.decl);
      if (fence) return [fence];
    }
    return [];
  }
}

function lowerStaticFieldInitsInner(lowerer: Lowerer, info: ClassInfo): IrStmt[] {
  // Standard semantics decorates first: TC39 evaluates decorator
  // expressions, creates the class, applies the decorators, and only THEN
  // runs static field initializers and static blocks (verified against
  // Node — the decorated result is what `this`/the class name mean inside
  // them). Legacy (`experimentalDecorators`) emits the opposite order: the
  // class definition, its heritage and every static initializer and block
  // run before the first decorator expression evaluates, so those calls
  // are appended after the items below.
  const legacy = info.decl !== null && isLegacyDecoratorSite(lowerer, info.decl);
  const out: IrStmt[] = legacy ? [] : [...lowerClassDecoration(lowerer, info)];
  const computedBase = info.decl
    ? lowerer.computedClassBases.get(lowerer.classNamer(info.decl))
    : undefined;
  if (info.factoryBaseExpression && info.def.baseValueGlobal) {
    const loc = locOf(info.factoryBaseExpression);
    const type: IrType = { kind: "classval", className: info.base!.def.name };
    out.push({
      kind: "assign",
      localId: info.def.baseValueGlobal,
      value: lowerer.lowerExprExpecting(info.factoryBaseExpression, type),
      loc,
    });
    out.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.classInherit",
        args: [
          lowerer.coerceToExpected(classValueRef(lowerer, info, info.decl!), DYN),
          lowerer.coerceToExpected(
            { kind: "varRef", localId: info.def.baseValueGlobal, type, loc },
            DYN,
          ),
        ],
        type: DYN,
        loc,
      },
      loc,
    });
  }
  if (computedBase && info.def.baseValueGlobal) {
    const loc = computedBase.value.loc;
    out.push({ kind: "assign", localId: info.def.baseValueGlobal, value: computedBase.value, loc });
    out.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.classInherit",
        args: [
          lowerer.coerceToExpected(classValueRef(lowerer, info, info.decl!), DYN),
          lowerer.coerceToExpected(
            {
              kind: "varRef",
              localId: info.def.baseValueGlobal,
              type: computedBase.value.type,
              loc,
            },
            DYN,
          ),
        ],
        type: DYN,
        loc,
      },
      loc,
    });
  }
  if (info.callableBase) {
    const { expression, constructorId, prototypeId } = info.callableBase;
    const loc = locOf(expression);
    out.push(
      {
        kind: "assign",
        localId: constructorId,
        value:
          info.decl && lowerer.computedCallableBases.has(info.decl)
            ? lowerer.coerceToExpected(lowerer.computedCallableBases.get(info.decl)!, DYN)
            : lowerer.lowerExprExpecting(expression, DYN),
        loc,
      },
      {
        kind: "assign",
        localId: prototypeId,
        value: info.callableBase.iterator
          ? iteratorPrototypeExpr(loc)
          : {
              kind: "libCall",
              fn: "dyn.classBasePrototype",
              args: [{ kind: "varRef", localId: constructorId, type: DYN, loc }],
              type: DYN,
              loc,
            },
        loc,
      },
    );
    // An iterator subclass's instances are driven by the runtime's helpers,
    // which read `next` and `return` (methods or accessors) through the
    // instance's view: its prototype holds every member.
    const prototype =
      info.callableBase.iterator && info.decl
        ? reflectClassPrototype(lowerer, info, loc, classValueRef(lowerer, info, info.decl))
        : classPrototypeData(lowerer, info, loc);
    if (prototype) out.push({ kind: "exprStmt", expr: prototype, loc });
    out.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.classInherit",
        args: [
          lowerer.coerceToExpected(classValueRef(lowerer, info, info.decl!), DYN),
          { kind: "varRef", localId: constructorId, type: DYN, loc },
        ],
        type: DYN,
        loc,
      },
      loc,
    });
  }
  if (legacy && info.decl !== null && info.classDecorators?.valueGlobalId !== undefined) {
    // The class binding exists once the class definition (heritage included)
    // completes. References to the name lower through this mutable global
    // when a decorator can replace the class, so it must already hold the
    // class while the static initializers and decorator bodies run.
    out.push({
      kind: "assign",
      localId: info.classDecorators.valueGlobalId,
      value: classValueRef(lowerer, info, info.decl),
      loc: locOf(info.decl),
    });
  }
  if (info.runtimeStatics && !info.localClass && info.decl) {
    out.push({
      kind: "exprStmt",
      expr: initializeRuntimeStatics(lowerer, info, classValueRef(lowerer, info, info.decl)),
      loc: locOf(info.decl),
    });
  }
  type Item =
    | { pos: number; kind: "field"; f: ClassInfo["staticFields"][number] }
    | { pos: number; kind: "block"; b: ts.ClassStaticBlockDeclaration };
  const items: Item[] = [
    // A runtime-statics class initializes the private static fields its
    // property table carries with its other initializers
    // (initializeRuntimeStatics). One whose table carries only its
    // `Symbol.hasInstance` hook keeps its native initializers here.
    ...info.staticFields
      .filter(
        (f) =>
          !(
            info.runtimeStatics &&
            f.name.startsWith("#") &&
            runtimeStaticDefines(lowerer, info, f.name)
          ),
      )
      .map((f): Item => ({
        pos: ts.tokenStartOfNode(f.initializer),
        kind: "field",
        f,
      })),
    ...(info.staticBlocks ?? []).map((b): Item => ({
      pos: ts.tokenStartOfNode(b),
      kind: "block",
      b,
    })),
  ].sort((a, b) => a.pos - b.pos);
  for (const item of items) {
    if (item.kind === "block") {
      // The block's body IS a Block statement: lowerStmts scopes its
      // let/const like any nested block and poisons per inner statement.
      const receiver = hasStaticThis(item.b.body)
        ? lowerer.declareHiddenLocal("%staticThis", {
            kind: "classval",
            className: info.def.name,
          })
        : null;
      if (receiver === null) {
        out.push(...lowerer.lowerStmts([item.b.body]));
        continue;
      }
      // `this` in a static block is the class constructor, exactly the
      // value a static field initializer's `this` names, so the block
      // lowers over a local holding that class value.
      lowerer.noteEdge(`%${info.def.name}.constructor`);
      out.push({
        kind: "varDecl",
        localId: receiver.id,
        init: {
          kind: "classRef",
          className: info.def.name,
          type: receiver.type,
          loc: locOf(item.b),
        },
        loc: locOf(item.b),
      });
      const previousThis = lowerer.ctx.thisLocal;
      try {
        lowerer.ctx.thisLocal = receiver;
        out.push(...lowerer.lowerStmts([item.b.body]));
      } finally {
        lowerer.ctx.thisLocal = previousThis;
      }
      continue;
    }
    const f = item.f;
    lowerer.countStatement(f.initializer, locOf(f.initializer).file);
    const diagsBefore = lowerer.diags.length;
    const sinkMark = lowerer.diagSinkMark();
    try {
      const previousThis = lowerer.ctx.thisLocal;
      const receiver =
        f.initializer.kind === ts.SyntaxKind.ThisKeyword || hasStaticThis(f.initializer)
          ? lowerer.declareHiddenLocal("%staticThis", {
              kind: "classval",
              className: info.def.name,
            })
          : null;
      if (receiver) {
        lowerer.noteEdge(`%${info.def.name}.constructor`);
        out.push({
          kind: "varDecl",
          localId: receiver.id,
          init: {
            kind: "classRef",
            className: info.def.name,
            type: receiver.type,
            loc: locOf(f.initializer),
          },
          loc: locOf(f.initializer),
        });
      }
      let value: IrExpr;
      try {
        if (receiver) lowerer.ctx.thisLocal = receiver;
        value = lowerer.lowerExprExpecting(f.initializer, f.type);
      } finally {
        lowerer.ctx.thisLocal = previousThis;
      }
      out.push({ kind: "assign", localId: f.globalId, value, loc: locOf(f.initializer) });
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      lowerer.countStatementFailed(f.initializer, locOf(f.initializer).file);
      if (isJsSourceFile(ts.getSourceFileOfNode(f.initializer))) {
        const fence =
          lowerer.diagSink === null
            ? lowerer.deferToRuntimeFence(diagsBefore, f.initializer, { kind: "statement" })
            : lowerer.capturedRuntimeFence(sinkMark, f.initializer);
        if (fence) out.push(fence);
      }
    }
  }
  // Legacy decorators evaluate and apply once the whole class definition,
  // static initializers and static blocks have run: member decorators first
  // (instance members in declaration order), then class decorators. The
  // class binding is initialized before the first decorator body runs, so a
  // cycle class's initialization flag is set here too (withClassInitFlag
  // also sets it after the statement; the second store is inert).
  if (legacy && info.decl !== null) {
    const flagStore = classInitFlagStore(lowerer, info.def.name, locOf(info.decl));
    if (flagStore !== null) out.push(flagStore);
    out.push(...lowerLegacyMemberDecorations(lowerer, info));
    if (info.classDecorators !== undefined) out.push(...lowerClassDecoration(lowerer, info));
    else out.push(...lowerLegacyConstructorDecorations(lowerer, info));
  }
  return out;
}

/** The `__param(i, d)` applications of a legacy declaration: every
 * decorator expression evaluates in parameter order first, then each applies
 * in REVERSE order as `(target, key, index)`; the return value is ignored
 * (tsc's `__param` answers undefined, so `d(...) || r` leaves `r` alone).
 * `key` is null for constructor parameters, whose call receives `undefined`
 * as the member name and the class itself as the target. */
function lowerLegacyParameterApplications(
  lowerer: Lowerer,
  entries: readonly LegacyParameterDecoration[],
  targetValue: IrExpr,
  keyValue: IrExpr | null,
  at: SrcLoc,
  /** `emitDecoratorMetadata` values: tsc's `__metadata` entries follow the
   * `__param` entries in the array, so they EVALUATE after the parameter
   * decorator expressions and APPLY before them. A class's design:paramtypes
   * entry is a class decorator: it receives the class value alone. */
  metadata: readonly IrExpr[] = [],
): IrStmt[] {
  const stmts: IrStmt[] = [];
  const targetLocal = lowerer.declareHiddenLocal("legacyparamtarget", DYN);
  const targetId = targetLocal.id;
  stmts.push({
    kind: "varDecl",
    localId: targetId,
    init: lowerer.coerceToExpected(targetValue, DYN),
    loc: at,
  });
  let keyId: string | null = null;
  if (keyValue !== null) {
    const local = lowerer.declareHiddenLocal("legacyparamkey", DYN);
    stmts.push({
      kind: "varDecl",
      localId: local.id,
      init: lowerer.coerceToExpected(keyValue, DYN),
      loc: at,
    });
    keyId = local.id;
  }
  const callees: { localId: string; index: number }[] = [];
  for (const entry of entries)
    for (const d of entry.decorators) {
      const callee = lowerer.declareHiddenLocal("legacyparam", DYN);
      stmts.push({
        kind: "varDecl",
        localId: callee.id,
        init: lowerer.lowerExprExpecting(d.expression, DYN),
        loc: locOf(d),
      });
      callees.push({ localId: callee.id, index: entry.index });
    }
  // The metadata entries evaluate after every parameter decorator expression
  // (they follow the __param entries in tsc's array).
  const metadataCallees: string[] = [];
  for (const value of metadata) {
    const callee = lowerer.declareHiddenLocal("legacymeta", DYN);
    stmts.push({ kind: "varDecl", localId: callee.id, init: value, loc: at });
    metadataCallees.push(callee.id);
  }
  // ...and apply before them, in reverse array order. Each application is
  // skipped when its decorator is falsy, as tsc's helper skips a falsy
  // array entry (Reflect.metadata is undefined without the polyfill).
  for (let i = metadataCallees.length - 1; i >= 0; i--)
    stmts.push({
      kind: "exprStmt",
      expr: {
        kind: "logical",
        op: "&&",
        left: { kind: "varRef", localId: metadataCallees[i]!, type: DYN, loc: at },
        right: {
          kind: "dynCall",
          callee: { kind: "varRef", localId: metadataCallees[i]!, type: DYN, loc: at },
          calleeName: "decorator",
          args: [{ kind: "varRef", localId: targetId, type: DYN, loc: at }],
          type: DYN,
          loc: at,
        },
        type: DYN,
        loc: at,
      },
      loc: at,
    });
  for (let i = callees.length - 1; i >= 0; i--) {
    const p = callees[i]!;
    stmts.push({
      kind: "exprStmt",
      expr: {
        kind: "dynCall",
        callee: { kind: "varRef", localId: p.localId, type: DYN, loc: at },
        calleeName: "decorator",
        args: [
          { kind: "varRef", localId: targetId, type: DYN, loc: at },
          keyId === null
            ? dynUndefinedExpr(at)
            : { kind: "varRef", localId: keyId, type: DYN, loc: at },
          lowerer.coerceToExpected({ kind: "numLit", value: p.index, type: F64, loc: at }, DYN),
        ],
        type: DYN,
        loc: at,
      },
      loc: at,
    });
  }
  return stmts;
}

/** Constructor parameter decorations of a legacy class with NO class
 * decorators: tsc still emits a decoration step for them (and a `C =
 * __decorate(...)` rebinding), so the applications run at the class
 * statement's decoration position over the class value. */
function lowerLegacyConstructorDecorations(lowerer: Lowerer, info: ClassInfo): IrStmt[] {
  const entries = info.legacyConstructorDecorations;
  if (entries === undefined || entries.length === 0 || info.decl === null) return [];
  const loc = locOf(info.decl);
  try {
    return lowerLegacyParameterApplications(
      lowerer,
      entries,
      classValueRef(lowerer, info, info.decl),
      null,
      loc,
      wantsDecoratorMetadata(lowerer, info.decl) ? classMetadata(lowerer, info.decl) : [],
    );
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
    lowerer.stats.statementsFailed++;
    lowerer.bumpFileStat(loc.file, "failed");
    return [];
  }
}

/** Legacy (`experimentalDecorators`) member decoration statements, emitted at
 * the class statement after the static initializers and blocks, in tsc's
 * emit order (instance members in declaration order, then static properties).
 * A METHOD evaluates its decorator expressions in source order, then its
 * parameter decorators, then applies everything in REVERSE order: parameter
 * decorators last-parameter-first as `(prototype, key, index)`, then the
 * method decorators with `(prototype, key, descriptor)` where the descriptor
 * starts as the observed prototype slot's. A truthy return replaces the
 * descriptor (`r = d(...) || r`), and the final descriptor is defined on the
 * prototype. A PROPERTY evaluates its decorator expressions and applies them
 * in reverse with `(target, key, undefined)`; a truthy return is defined on
 * the target. The census made every decorated method name an observed
 * prototype slot, so calls and reads see a replaced value. */
function lowerLegacyMemberDecorations(lowerer: Lowerer, info: ClassInfo): IrStmt[] {
  const members = info.legacyMemberDecorations;
  if (members === undefined || members.length === 0 || info.decl === null) return [];
  const loc = locOf(info.decl);
  const stmts: IrStmt[] = [];
  const runtimeRootedAncestor = (start: ClassInfo | null): boolean => {
    for (let current = start; current; current = current.base)
      if (
        current.def.runtime ||
        current.builtinError ||
        current.builtinEmitter ||
        current.builtinStream
      )
        return true;
    return false;
  };
  if (runtimeRootedAncestor(info)) {
    // Instance reads and calls on a class rooted in a runtime-provided
    // built-in answer from the compiled/rooted class, not from a reflected
    // prototype, so a decorator-installed replacement would never run.
    const first = members[0]!;
    lowerer.unsupported(
      "SC1090",
      first.decorators[0] ?? first.parameters[0]!.decorators[0]!,
      `legacy ${first.kind} decorators on a class rooted in a built-in error ('${info.def.jsName ?? info.def.name}' instances answer from the runtime class, so a decorator-installed replacement would not run)`,
    );
  }
  try {
    let prototypeLocal: string | null = null;
    const prototypeTarget = (at: SrcLoc): string => {
      if (prototypeLocal === null) {
        const prototype = classPrototypeData(lowerer, info, loc);
        if (prototype === null) {
          lowerer.unsupported(
            "SC1090",
            members[0]!.decorators[0] ?? members[0]!.parameters[0]!.decorators[0]!,
            'member decorators under "experimentalDecorators" (this class has no static prototype object to decorate)',
          );
        }
        const local = lowerer.declareHiddenLocal("legacyproto", DYN);
        stmts.push({
          kind: "varDecl",
          localId: local.id,
          init: lowerer.coerceToExpected(prototype, DYN),
          loc: at,
        });
        prototypeLocal = local.id;
      }
      return prototypeLocal;
    };
    let accessorProtoLocal: string | null = null;
    const accessorTarget = (at: SrcLoc): string => {
      if (accessorProtoLocal === null) {
        const view = reflectClassPrototype(
          lowerer,
          info,
          loc,
          classValueRef(lowerer, info, info.decl!),
        );
        if (view === null) {
          lowerer.unsupported(
            "SC1090",
            members[0]!.decorators[0]!,
            'accessor decorators under "experimentalDecorators" (this class has no reflectable prototype to decorate)',
          );
        }
        const local = lowerer.declareHiddenLocal("legacyaccessor", DYN);
        stmts.push({
          kind: "varDecl",
          localId: local.id,
          init: lowerer.coerceToExpected(view, DYN),
          loc: at,
        });
        accessorProtoLocal = local.id;
      }
      return accessorProtoLocal;
    };
    let classLocal: string | null = null;
    const classTarget = (at: SrcLoc): string => {
      if (classLocal === null) {
        const local = lowerer.declareHiddenLocal("legacyclass", DYN);
        stmts.push({
          kind: "varDecl",
          localId: local.id,
          init: lowerer.coerceToExpected(classValueRef(lowerer, info, info.decl!), DYN),
          loc: at,
        });
        classLocal = local.id;
      }
      return classLocal;
    };
    const dateRooted = (start: ClassInfo | null): boolean => {
      for (let current = start; current; current = current.base)
        if (current.extendsDate !== undefined) return true;
      return false;
    };
    for (const entry of members) {
      const at = locOf(entry.member);
      // A Date subclass's instance accessor reads answer from the runtime
      // date class, not the reflected prototype, so a decorator-installed
      // replacement would be bypassed. Refuse the combination instead.
      if (entry.kind === "accessor" && dateRooted(info))
        lowerer.unsupported(
          "SC1090",
          entry.decorators[0]!,
          "accessor decorators on a class extending Date (instance accessor reads answer from the runtime date class, so a decorator-installed replacement would be bypassed)",
        );
      const targetId =
        entry.kind === "accessor"
          ? accessorTarget(at)
          : entry.static
            ? classTarget(at)
            : prototypeTarget(at);
      const target = (dLoc: SrcLoc): IrExpr => ({
        kind: "varRef",
        localId: targetId,
        type: DYN,
        loc: dLoc,
      });
      const keyLocal = lowerer.declareHiddenLocal("legacykey", DYN);
      stmts.push({
        kind: "varDecl",
        localId: keyLocal.id,
        init: lowerer.coerceToExpected(
          { kind: "strLit", value: entry.name, type: STRING, loc: at },
          DYN,
        ),
        loc: at,
      });
      const key = (dLoc: SrcLoc): IrExpr => ({
        kind: "varRef",
        localId: keyLocal.id,
        type: DYN,
        loc: dLoc,
      });
      // Every decorator expression evaluates in SOURCE order before the
      // first application runs: the member decorators first, then the
      // parameter decorators in parameter order (tsc's array order).
      const callees: { localId: string; decorator: ts.Decorator }[] = [];
      const paramCallees: { localId: string; index: number }[] = [];
      for (const d of entry.decorators) {
        const callee = lowerer.declareHiddenLocal("legacydec", DYN);
        stmts.push({
          kind: "varDecl",
          localId: callee.id,
          init: lowerer.lowerExprExpecting(d.expression, DYN),
          loc: locOf(d),
        });
        callees.push({ localId: callee.id, decorator: d });
      }
      for (const parameter of entry.parameters)
        for (const d of parameter.decorators) {
          const callee = lowerer.declareHiddenLocal("legacyparam", DYN);
          stmts.push({
            kind: "varDecl",
            localId: callee.id,
            init: lowerer.lowerExprExpecting(d.expression, DYN),
            loc: locOf(d),
          });
          paramCallees.push({ localId: callee.id, index: parameter.index });
        }
      // `emitDecoratorMetadata` design-type entries follow the __param
      // entries in tsc's array: evaluated after every decorator expression
      // and applied before them, in reverse array order.
      const metaCallees: string[] = [];
      if (wantsDecoratorMetadata(lowerer, entry.member))
        for (const value of declarationMetadata(lowerer, entry.member, info.decl)) {
          const callee = lowerer.declareHiddenLocal("legacymeta", DYN);
          stmts.push({ kind: "varDecl", localId: callee.id, init: value, loc: at });
          metaCallees.push(callee.id);
        }
      if (entry.kind === "method" && entry.decorators.length === 0 && metaCallees.length === 0) {
        // Only parameter decorators: they receive the prototype, the key
        // and the index; the member's own descriptor is unchanged, so no
        // descriptor object or definition is needed.
        for (let i = paramCallees.length - 1; i >= 0; i--) {
          const p = paramCallees[i]!;
          stmts.push({
            kind: "exprStmt",
            expr: {
              kind: "dynCall",
              callee: { kind: "varRef", localId: p.localId, type: DYN, loc: at },
              calleeName: "decorator",
              args: [
                target(at),
                key(at),
                lowerer.coerceToExpected(
                  { kind: "numLit", value: p.index, type: F64, loc: at },
                  DYN,
                ),
              ],
              type: DYN,
              loc: at,
            },
            loc: at,
          });
        }
      } else if (entry.kind === "method" || entry.kind === "accessor") {
        if (entry.kind === "method" && info.prototypeOriginals?.get(entry.name) === undefined) {
          lowerer.unsupported(
            "SC1090",
            entry.decorators[0] ?? entry.parameters[0]!.decorators[0]!,
            `method decorators under "experimentalDecorators" on '${entry.name}' (its prototype slot has no static lowering)`,
          );
        }
        // The descriptor is read from the prototype at decoration time, as
        // tsc's `Object.getOwnPropertyDescriptor(target, key)` does: a static
        // block or an earlier decorator factory may already have replaced the
        // method, and that definition is what the decorators must see and
        // redefine.
        let descriptorId = lowerer.declareHiddenLocal("legacydesc", DYN).id;
        stmts.push({
          kind: "varDecl",
          localId: descriptorId,
          init: {
            kind: "libCall",
            fn: "dyn.getOwnPropertyDescriptor",
            args: [target(at), key(at)],
            type: DYN,
            loc: at,
          },
          loc: at,
        });
        // The design-type decorators apply before the parameter decorators
        // (tsc's array order is [member decorators, __param entries,
        // __metadata entries], applied in reverse), each skipped when
        // falsy, as the helper skips a falsy array entry.
        for (let i = metaCallees.length - 1; i >= 0; i--) {
          const calleeRef = varRef(metaCallees[i]!, DYN, at);
          const previous = varRef(descriptorId, DYN, at);
          const result = lowerer.declareHiddenLocal("legacyres", DYN);
          stmts.push({
            kind: "varDecl",
            localId: result.id,
            init: {
              kind: "logical",
              op: "||",
              left: {
                kind: "logical",
                op: "&&",
                left: calleeRef,
                right: {
                  kind: "logical",
                  op: "||",
                  left: {
                    kind: "dynCall",
                    callee: calleeRef,
                    calleeName: "decorator",
                    args: [target(at), key(at), previous],
                    type: DYN,
                    loc: at,
                  },
                  right: previous,
                  type: DYN,
                  loc: at,
                },
                type: DYN,
                loc: at,
              },
              right: previous,
              type: DYN,
              loc: at,
            },
            loc: at,
          });
          descriptorId = result.id;
        }
        // Parameter decorators apply first (reverse parameter order, and
        // within one parameter reverse source order); __param ignores the
        // descriptor and its undefined result leaves `r` alone.
        for (let i = paramCallees.length - 1; i >= 0; i--) {
          const p = paramCallees[i]!;
          const dLoc = at;
          stmts.push({
            kind: "exprStmt",
            expr: {
              kind: "dynCall",
              callee: { kind: "varRef", localId: p.localId, type: DYN, loc: dLoc },
              calleeName: "decorator",
              args: [
                target(dLoc),
                key(dLoc),
                lowerer.coerceToExpected(
                  { kind: "numLit", value: p.index, type: F64, loc: dLoc },
                  DYN,
                ),
              ],
              type: DYN,
              loc: dLoc,
            },
            loc: dLoc,
          });
        }
        for (let i = callees.length - 1; i >= 0; i--) {
          const d = callees[i]!.decorator;
          const dLoc = locOf(d);
          const callee = callees[i]!.localId;
          const previous: IrExpr = { kind: "varRef", localId: descriptorId, type: DYN, loc: dLoc };
          const calleeRef: IrExpr = { kind: "varRef", localId: callee, type: DYN, loc: dLoc };
          const call: IrExpr = {
            kind: "dynCall",
            callee: calleeRef,
            calleeName: "decorator",
            args: [target(dLoc), key(dLoc), previous],
            type: DYN,
            loc: dLoc,
          };
          const result = lowerer.declareHiddenLocal("legacyres", DYN);
          // `d && (d(...) || r) || r`: a falsy decorator is skipped, as
          // tsc's helper does, and the accumulated result survives.
          stmts.push({
            kind: "varDecl",
            localId: result.id,
            init: {
              kind: "logical",
              op: "||",
              left: {
                kind: "logical",
                op: "&&",
                left: calleeRef,
                right: {
                  kind: "logical",
                  op: "||",
                  left: call,
                  right: previous,
                  type: DYN,
                  loc: dLoc,
                },
                type: DYN,
                loc: dLoc,
              },
              right: previous,
              type: DYN,
              loc: dLoc,
            },
            loc: dLoc,
          });
          descriptorId = result.id;
        }
        stmts.push({
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.defineProperty",
            args: [
              target(at),
              key(at),
              { kind: "varRef", localId: descriptorId, type: DYN, loc: at },
            ],
            type: DYN,
            loc: at,
          },
          loc: at,
        });
      } else {
        // A property decorator's descriptor argument is `undefined`; a
        // truthy return is defined on the target. A returned accessor
        // descriptor would be bypassed by a constructor-assigned field
        // (useDefineForClassFields: false), so that shape is a named fence.
        const defineSemantics = !parameterPropertiesFirst(lowerer, info);
        // A decorator can install an accessor on the prototype even when its
        // declared return is void. With constructor-assigned fields Node's
        // `this.x = v` goes through that setter, but compiled field writes are
        // direct own-field stores, so the pattern is refused rather than
        // silently diverging.
        if (!entry.static && !defineSemantics)
          lowerer.unsupported(
            "SC1090",
            entry.decorators[0]!,
            'instance property decorators under "experimentalDecorators" in a project whose fields are assigned in the constructor (useDefineForClassFields: false or a target below ES2022; a decorator-installed prototype accessor would be bypassed by the compiled field write)',
          );
        for (const d of entry.decorators) {
          const mapped = lowerer.mapTypeOf(lowerer.typeOf(d.expression));
          const voidReturn =
            mapped !== null &&
            mapped.kind === "func" &&
            (mapped.ret.kind === "void" || mapped.ret.kind === "undefinedT");
          if (!voidReturn && (entry.static || !defineSemantics))
            lowerer.unsupported(
              "SC1090",
              d,
              entry.static
                ? 'static property decorators that return a descriptor under "experimentalDecorators" (static reads keep their direct field lowering)'
                : 'property decorators that return a descriptor under "experimentalDecorators" in a project with constructor-assigned fields (useDefineForClassFields: false; the field write would bypass the descriptor)',
            );
        }
        // tsc passes the accumulated result (initially undefined) as the
        // decorator's third argument and keeps a truthy return; after the
        // reverse applications a truthy result is defined on the target. The
        // design-type entries follow the member decorators in the array, so
        // they apply first.
        const propertyChain = [
          ...callees.map((c) => ({ localId: c.localId, loc: locOf(c.decorator) })),
          ...metaCallees.map((localId) => ({ localId, loc: at })),
        ];
        let resultId: string | null = null;
        for (let i = propertyChain.length - 1; i >= 0; i--) {
          const dLoc = propertyChain[i]!.loc;
          const previous: IrExpr =
            resultId === null
              ? dynUndefinedExpr(dLoc)
              : { kind: "varRef", localId: resultId, type: DYN, loc: dLoc };
          const calleeRef: IrExpr = {
            kind: "varRef",
            localId: propertyChain[i]!.localId,
            type: DYN,
            loc: dLoc,
          };
          const result = lowerer.declareHiddenLocal("legacyres", DYN);
          stmts.push({
            kind: "varDecl",
            localId: result.id,
            init: {
              kind: "logical",
              op: "||",
              left: {
                kind: "logical",
                op: "&&",
                left: calleeRef,
                right: {
                  kind: "logical",
                  op: "||",
                  left: {
                    kind: "dynCall",
                    callee: calleeRef,
                    calleeName: "decorator",
                    args: [target(dLoc), key(dLoc), previous],
                    type: DYN,
                    loc: dLoc,
                  },
                  right: previous,
                  type: DYN,
                  loc: dLoc,
                },
                type: DYN,
                loc: dLoc,
              },
              right: previous,
              type: DYN,
              loc: dLoc,
            },
            loc: dLoc,
          });
          resultId = result.id;
        }
        if (resultId !== null) {
          stmts.push({
            kind: "if",
            cond: {
              kind: "dynTest",
              test: "truthy",
              value: { kind: "varRef", localId: resultId, type: DYN, loc: at },
              type: BOOL,
              loc: at,
            },
            then: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.defineProperty",
                  args: [
                    target(at),
                    key(at),
                    { kind: "varRef", localId: resultId, type: DYN, loc: at },
                  ],
                  type: DYN,
                  loc: at,
                },
                loc: at,
              },
            ],
            else_: null,
            loc: at,
          });
        }
      }
    }
    return stmts;
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
    lowerer.stats.statementsFailed++;
    lowerer.bumpFileStat(loc.file, "failed");
    return [];
  }
}

/** Legacy member decorations on a class with a GENERIC subclass cannot stay
 * exact: a generic subclass compiles per instantiation, and an instantiated
 * family has no reflected prototype of its own, so calls on its instances
 * would run the declared member and silently bypass a decorator-installed
 * replacement (a security wrapper, for example). Refuse the combination with
 * a named diagnostic instead of diverging. */
export function validateLegacyMemberDispatch(lowerer: Lowerer): void {
  for (const info of lowerer.classes.values()) {
    const members = info.legacyMemberDecorations;
    if (members === undefined || members.length === 0) continue;
    for (const candidate of lowerer.classes.values()) {
      if (candidate === info) continue;
      if (candidate.generic === undefined && candidate.genericInstance === undefined) continue;
      if (candidate.def.name === info.def.name) continue;
      if (!lowerer.isSubclassOf(candidate.def.name, info.def.name)) continue;
      const first = members[0]!;
      lowerer.unsupported(
        "SC1090",
        first.decorators[0] ?? first.parameters[0]!.decorators[0]!,
        `legacy ${first.kind} decorators on '${info.def.jsName ?? info.def.name}' with a generic subclass ('${candidate.def.jsName ?? candidate.def.name}' instances would run the declared member and bypass the decorated one)`,
      );
    }
  }
}

/** Post-collection analysis of a decorated class (all shapes registered —
 * a decorator's return type may name a subclass declared BELOW the
 * class). Classifies every class-level decorator by its checker type:
 * exactly one parameter, itself a classval the decorated class legally
 * flows into (the class, or a base sharing its completed constructor
 * ABI — the classval widening rule), returning void/undefined (an
 * effect-only decorator) or the class/a same-ABI subclass (a REPLACING
 * decorator, whose result rebinds the name). Everything else is a named
 * fence: the standard context parameter, structural sibling
 * replacements tsc admits but the nominal classval world cannot carry,
 * unions mixing the class with undefined. A replacing decorator
 * registers the mutable classval global the name rebinds through, and
 * fences the two shapes the value rebinding cannot keep exact —
 * subclasses of the decorated class (the compiled hierarchy is fixed at
 * build time; the runtime base would be the decoration result) and
 * namespace-nested declarations (qualified references resolve the class
 * directly, not through the rebound value). */
export function analyzeClassDecoration(lowerer: Lowerer, info: ClassInfo): void {
  const cd = info.classDecorators;
  if (!cd || cd.shapes !== undefined || cd.poisoned) return;
  const display = info.def.jsName ?? info.def.name;
  try {
    const shapes: NonNullable<ClassDecorationInfo["shapes"]> = [];
    for (const d of cd.nodes) {
      // An ambient declaration NOTHING defines (`declare let dec: any`,
      // `declare function dec<T>(t: T): T` — the conformance corpus's
      // dominant decorator shape): Node erases it, so the decorator
      // EXPRESSION itself throws ReferenceError when the class statement
      // evaluates. That is runnable semantics, not a fence — the
      // undefRead story (the ambient `declare const` stance verbatim).
      // Factory spellings ride along: `@dec("x")` evaluates the CALLEE
      // before any argument, so the ReferenceError is still the first
      // observable effect.
      const ambientCallee =
        ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression)
          ? d.expression.expression
          : ts.isIdentifier(d.expression)
            ? d.expression
            : null;
      if (ambientCallee !== null) {
        const sym = lowerer.resolveValueSymbol(ambientCallee);
        const vdecl = sym && !lowerer.isStdlibSymbol(sym) ? sym.declarations[0] : undefined;
        const ambientVar =
          vdecl !== undefined &&
          ts.isVariableDeclaration(vdecl) &&
          vdecl.initializer === undefined &&
          (ts.getCombinedModifierFlags(vdecl) & ts.ModifierFlags.Ambient) !== 0 &&
          !ts.getSourceFileOfNode(vdecl).isDeclarationFile;
        if (ambientVar || ambientUndefinedFnSymbolOf(lowerer, ambientCallee) !== null) {
          shapes.push({ kind: "ambientThrow", name: ambientCallee.text });
          continue;
        }
      }
      const t = lowerer.typeOf(d.expression);
      // Param-count first, off the checker signature: the context-taking
      // shape deserves its own name before mapType (whose failure on
      // ClassDecoratorContext would blur the story).
      const sigs = lowerer.checker.getCallSignatures(t);
      if (sigs.length === 1 && sigs[0]!.getParameters().length > 1) {
        lowerer.unsupported(
          "SC1090",
          d,
          "class decorators that take the standard 'context' parameter (its object — addInitializer, metadata — has no static lowering; single-parameter decorators compile)",
        );
      }
      const mapped = lowerer.mapTypeOf(t);
      if (!mapped || mapped.kind !== "func" || mapped.rest === true || mapped.params.length > 1) {
        if (cd.legacy === true) {
          shapes.push({ kind: "dynamic" });
          continue;
        }
        lowerer.unsupported(
          "SC1090",
          d,
          "class decorators without one concrete (class) => class-or-void signature ('any'-typed and generic decorators have no compilable call ABI — declare the parameter as the class type)",
        );
      }
      // The parameter: a classval slot the decorated class's object can
      // legally inhabit — the class itself, or a BASE with the same
      // completed constructor ABI (the classval widening rule).
      if (mapped.params.length === 1) {
        const p = mapped.params[0]!;
        const paramOk =
          p.kind === "classval" &&
          (p.className === info.def.name ||
            (isSubclassOf(lowerer, info.def.name, p.className) &&
              (() => {
                const sup = lowerer.classes.get(p.className);
                return sup !== undefined && !sup.generic && ctorAbiEquals(lowerer, info, sup);
              })()));
        if (!paramOk) {
          if (cd.legacy === true) {
            shapes.push({ kind: "dynamic" });
            continue;
          }
          lowerer.unsupported(
            "SC1090",
            d,
            `class decorators whose parameter is not the decorated class ('${display}' cannot flow into a '${lowerer.fmt(p)}' slot — declare the parameter as 'typeof ${display}' or a base class sharing its constructor signature)`,
          );
        }
      }
      // The return: void/undefined keeps the original binding; the class
      // itself or a same-ABI SUBCLASS is a legal replacement (a classval
      // of the decorated class per the flow rule). tsc also admits
      // structurally-compatible siblings and bases — the nominal classval
      // world cannot carry those, so they fence by name.
      const ret = mapped.ret;
      const replaces = ret.kind === "classval";
      if (replaces) {
        const retOk =
          ret.className === info.def.name ||
          (isSubclassOf(lowerer, ret.className, info.def.name) &&
            (() => {
              const sub = lowerer.classes.get(ret.className);
              return sub !== undefined && !sub.generic && ctorAbiEquals(lowerer, sub, info);
            })());
        if (!retOk) {
          lowerer.unsupported(
            "SC1090",
            d,
            `class decorators returning '${lowerer.fmt(ret)}' (a replacement must be '${display}' itself or a subclass sharing its constructor signature — tsc's structural check admits shapes the compiled nominal hierarchy cannot rebind)`,
          );
        }
      } else if (ret.kind !== "void") {
        if (cd.legacy === true) {
          shapes.push({ kind: "dynamic" });
          continue;
        }
        lowerer.unsupported(
          "SC1090",
          d,
          `class decorators returning '${lowerer.fmt(ret)}' (supported returns: the decorated class type, a subclass with the same constructor signature, or void)`,
        );
      }
      shapes.push({ kind: "call", funcType: mapped, replaces });
    }
    // A dynamic decorator's result cannot be checked at compile time, and a
    // replacement constructor would be invisible to already-compiled
    // subclasses (they extend the original class), so the combination is
    // refused rather than silently bypassed.
    if (shapes.some((s) => s.kind === "dynamic") && info.subclasses.length > 0)
      lowerer.unsupported(
        "SC1090",
        cd.nodes[0]!,
        `legacy class decorators that the compiled call cannot verify on '${display}', which has subclasses ('${info.subclasses[0]!.def.jsName ?? info.subclasses[0]!.def.name}' extends '${display}': a replacement constructor would be bypassed by the compiled subclass — decorate the leaf classes)`,
      );
    // A class whose base comes from a factory call answers its statics
    // through the run-time base, and a decoration body cannot read or
    // replace those statics there; typed static calls keep reading the
    // compiled method, so a decorator that installs a replacement would be
    // bypassed (and its reads of the statics differ from Node's). Refuse
    // the combination instead of compiling it with the guard skipped.
    if (
      (info.factoryBaseExpression !== undefined || info.def.baseValueGlobal !== undefined) &&
      ((info.staticMethods?.size ?? 0) > 0 ||
        info.staticFields.length > 0 ||
        (info.staticBlocks?.length ?? 0) > 0)
    )
      lowerer.unsupported(
        "SC1090",
        cd.nodes[0]!,
        "legacy class decorators on a class whose base comes from a factory call and that declares static members (the decorator cannot observe or replace those statics, and typed static calls keep the compiled method — extend a named class, or declare the statics on the named base)",
      );
    const typedReplace = shapes.some((s) => s.kind === "call" && s.replaces);
    if (typedReplace || shapes.some((s) => s.kind === "dynamic")) {
      // The name can rebind at runtime: every reference must route
      // through the decoration result. A TYPED replacing decorator cannot
      // keep a compiled subclass (its base pointer, vtable prefix, and
      // interval are fixed at build time, but JS would extend the
      // decoration result) or a namespace-nested declaration exact; the
      // dynamic path checks the result against the class at run time, so
      // those shapes stay available there.
      if (typedReplace && info.subclasses.length > 0) {
        lowerer.unsupported(
          "SC1090",
          cd.nodes[0]!,
          `class decorators that can replace a class with subclasses ('${info.subclasses[0]!.def.jsName ?? info.subclasses[0]!.def.name}' extends '${display}', but the runtime base would be the decoration result — return void, or decorate the leaf classes)`,
        );
      }
      if (typedReplace && info.decl && !ts.isSourceFile(info.decl.parent)) {
        lowerer.unsupported(
          "SC1090",
          cd.nodes[0]!,
          "class decorators that can replace a namespace-nested class (qualified references resolve the declaration directly — return void, or declare the class at top level)",
        );
      }
      const globalId = `%g.dec.${info.def.name}`;
      lowerer.globalsList.push({
        id: globalId,
        name: `${display}.decorated`,
        type: { kind: "classval", className: info.def.name },
        mutable: true,
      });
      cd.valueGlobalId = globalId;
    }
    cd.shapes = shapes;
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
    cd.poisoned = true;
  }
}

/** The decoration statements of a decorated class — the %init code that
 * runs at the class statement's position, BEFORE its static field
 * initializers and blocks (lowerStaticFieldInits composes them; the
 * lower-modules interleave places the whole bundle). Verified Node
 * order: decorator expressions evaluate in SOURCE order (factories run
 * here), then applications run in REVERSE member order over the class
 * object, each replacing decorator's non-undefined result feeding the
 * next application; the final value binds the class name (the mutable
 * classval global) when any decorator can replace. */
function lowerClassDecoration(lowerer: Lowerer, info: ClassInfo): IrStmt[] {
  const cd = info.classDecorators;
  if (!cd || cd.poisoned || cd.shapes === undefined || info.decl === null) return [];
  const loc = locOf(info.decl);
  const stmts: IrStmt[] = [];
  try {
    // 1. Decorator expressions evaluate in source order, into hidden
    // locals — a later factory's side effects must not precede an
    // earlier one's, and every expression evaluates before any applies.
    // An ambient (never-defined) decorator name throws Node's
    // ReferenceError HERE: earlier expressions still evaluate, nothing
    // after — expression, application, or the class's own static
    // initializers — ever runs (the %init unwinds).
    const temps: (
      | {
          kind: "call";
          localId: string;
          funcType: Extract<IrType, { kind: "func" }>;
          replaces: boolean;
        }
      | { kind: "dynamic"; localId: string }
    )[] = [];
    for (let i = 0; i < cd.nodes.length; i++) {
      const d = cd.nodes[i]!;
      const shape = cd.shapes[i]!;
      if (shape.kind === "ambientThrow") {
        stmts.push({
          kind: "exprStmt",
          expr: nsUndefRead(lowerer, shape.name, d, F64),
          loc: locOf(d),
        });
        return stmts;
      }
      if (shape.kind === "dynamic") {
        const value = lowerer.lowerExprExpecting(d.expression, DYN);
        const local = lowerer.declareHiddenLocal("dec", DYN);
        stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: locOf(d) });
        temps.push({ kind: "dynamic", localId: local.id });
        continue;
      }
      const value = lowerer.lowerExprExpecting(d.expression, shape.funcType);
      const local = lowerer.declareHiddenLocal("dec", shape.funcType);
      stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: locOf(d) });
      temps.push({
        kind: "call",
        localId: local.id,
        funcType: shape.funcType,
        replaces: shape.replaces,
      });
    }
    // 1b. LEGACY constructor parameter decorators evaluate after the class
    // decorator expressions and apply before them (tsc's `__param` entries
    // follow the class decorators in the array). `emitDecoratorMetadata`
    // appends a `design:paramtypes` entry after them.
    if (cd.legacy === true) {
      const parameters = info.legacyConstructorDecorations ?? [];
      const metadata = wantsDecoratorMetadata(lowerer, info.decl)
        ? classMetadata(lowerer, info.decl)
        : [];
      if (parameters.length > 0 || metadata.length > 0)
        stmts.push(
          ...lowerLegacyParameterApplications(
            lowerer,
            parameters,
            classValueRef(lowerer, info, info.decl),
            null,
            loc,
            metadata,
          ),
        );
    }
    // 1c. STANDARD semantics: the heritage is read after every decorator
    // factory evaluated and before the class exists, so a cycle class read
    // there throws its ReferenceError at this point, exactly where Node
    // throws it. LEGACY semantics evaluates heritage at the head of the class
    // statement (withClassInitFlag emits those checks there) — decorators come
    // after the class body, so nothing here may re-read it.
    if (cd.legacy !== true) stmts.push(...lowerer.heritageChecksFor(info.decl, loc));
    // 2. Applications, reverse order, over the accumulating class value.
    let current: IrExpr = classValueRef(lowerer, info, info.decl);
    for (let i = temps.length - 1; i >= 0; i--) {
      const t = temps[i]!;
      const dLoc = locOf(cd.nodes[i]!);
      if (t.kind === "dynamic") {
        const target: IrType = { kind: "classval", className: info.def.name };
        const call: IrExpr = {
          kind: "dynCall",
          callee: { kind: "varRef", localId: t.localId, type: DYN, loc: dLoc },
          calleeName: "decorator",
          args: [lowerer.coerceToExpected(current, DYN)],
          type: DYN,
          loc: dLoc,
        };
        // `result || current`, then the checked cast back to the class value:
        // a decorator that returns a different constructor is refused at run
        // time rather than silently ignored.
        const chained: IrExpr = {
          kind: "logical",
          op: "||",
          left: call,
          right: lowerer.coerceToExpected(current, DYN),
          type: DYN,
          loc: dLoc,
        };
        const calleeRef: IrExpr = { kind: "varRef", localId: t.localId, type: DYN, loc: dLoc };
        const res = lowerer.declareHiddenLocal("decres", target);
        // falsy decorator skipped; the class value otherwise takes the
        // chained result (tsc's `if (d = decorators[i]) ... || r`).
        stmts.push({
          kind: "varDecl",
          localId: res.id,
          init: lowerer.coerceToExpected(
            {
              kind: "logical",
              op: "||",
              left: {
                kind: "logical",
                op: "&&",
                left: calleeRef,
                right: chained,
                type: DYN,
                loc: dLoc,
              },
              right: lowerer.coerceToExpected(current, DYN),
              type: DYN,
              loc: dLoc,
            },
            target,
          ),
          loc: dLoc,
        });
        current = { kind: "varRef", localId: res.id, type: target, loc: dLoc };
        continue;
      }
      const callee: IrExpr = { kind: "varRef", localId: t.localId, type: t.funcType, loc: dLoc };
      const args: IrExpr[] = [];
      if (t.funcType.params.length === 1) {
        const p = t.funcType.params[0]!;
        const widened = lowerer.coerceToExpected(current, p);
        lowerer.requireExactShape(cd.nodes[i]!, widened.type, p);
        args.push(widened);
      }
      const call: IrExpr = { kind: "callValue", callee, args, type: t.funcType.ret, loc: dLoc };
      if (t.replaces) {
        const target: IrType = { kind: "classval", className: info.def.name };
        const widened = lowerer.coerceToExpected(call, target);
        lowerer.requireExactShape(cd.nodes[i]!, widened.type, target);
        const res = lowerer.declareHiddenLocal("decres", target);
        stmts.push({ kind: "varDecl", localId: res.id, init: widened, loc: dLoc });
        current = { kind: "varRef", localId: res.id, type: target, loc: dLoc };
      } else {
        stmts.push({ kind: "exprStmt", expr: call, loc: dLoc });
      }
    }
    // 3. The binding: TC39 rebinds the class name to the final result.
    if (cd.valueGlobalId !== undefined) {
      stmts.push({ kind: "assign", localId: cd.valueGlobalId, value: current, loc });
    }
    return stmts;
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
    lowerer.stats.statementsFailed++;
    lowerer.bumpFileStat(loc.file, "failed");
    return [];
  }
}

/** Whether `c` itself declares the static property `name`: a member its
 * body declares (declaredStatics), or one in its collected tables (which
 * also hold the statics of classes that have no body to read). An accessor
 * collects as the static methods `get:name` and `set:name`. */
function hasOwnStatic(c: ClassInfo, name: string): boolean {
  return (
    c.declaredStatics?.has(name) === true ||
    c.staticFields.some((f) => f.name === name) ||
    c.staticMethods?.has(name) === true ||
    c.staticMethods?.has(`get:${name}`) === true ||
    c.staticMethods?.has(`set:${name}`) === true ||
    c.genericStatics?.has(name) === true
  );
}

/** The class that answers for the static property `name` read through
 * `info`: the nearest class at or above `info` that declares it, the
 * compile-time prototype-chain walk. A declaration shadows every
 * declaration above it whatever its kind, as an own property does in
 * JavaScript: a getter over an inherited method, a field without an
 * initializer over an initialized one, a method named by a string. A
 * `get:name`/`set:name` lookup asks for the property `name`. Null when no
 * class declares it. */
export function staticDeclarerOf(info: ClassInfo | null, name: string): ClassInfo | null {
  const property = name.startsWith("get:") || name.startsWith("set:") ? name.slice(4) : name;
  for (let c = info; c; c = c.base) if (hasOwnStatic(c, property)) return c;
  return null;
}

/** The static field or method `name` as `info` resolves it: the one its
 * nearest declarer (staticDeclarerOf) collected (`D.x` reads C's global
 * when C declared x and nothing between redeclares it; a redeclaration
 * shadows with its OWN storage, exactly JS). Null when the nearest
 * declaration is of another kind, has no lowering, or does not exist. */
export function findStaticOn(
  lowerer: Lowerer,
  info: ClassInfo | null,
  name: string,
):
  | { declarer: ClassInfo; field: ClassInfo["staticFields"][number]; method?: undefined }
  | {
      declarer: ClassInfo;
      method: {
        params: ParamShape[];
        ret: IrType;
        member: StaticMethodDeclaration;
        receiverInfo?: GenericFnInfo;
      };
      field?: undefined;
    }
  | null {
  const c = staticDeclarerOf(info, name);
  if (!c) return null;
  const field = c.staticFields.find((s) => s.name === name);
  if (field) return { declarer: c, field };
  const method = c.staticMethods?.get(name);
  if (method) return { declarer: c, method };
  return null;
}

/** True when some STRICT descendant of `info` redeclares static `name` —
 * the through-a-VALUE devirtualization test: a classval(info) slot can
 * hold any descendant, and a shadowing redeclaration means the runtime
 * class decides which storage answers. */
export function staticShadowBelow(info: ClassInfo, name: string): boolean {
  return info.subclasses.some((s) => hasOwnStatic(s, name) || staticShadowBelow(s, name));
}

/** The undefined-armed slot of a field that can be read before its
 * assignment, or null for a type with no such slot: a checked-dynamic slot
 * holds undefined as it is, and a unit, generator or caught value has no
 * union arm. */
function deferredSlotType(lowerer: Lowerer, declared: IrType): IrType | null {
  if (
    isUnitType(declared) ||
    declared.kind === "dyn" ||
    declared.kind === "generator" ||
    declared.kind === "void" ||
    declared.kind === "caught"
  )
    return null;
  if (declared.kind === "union") {
    if (lowerer.armTag(declared.unionId, UNDEFINED_T) >= 0) return null;
    const widened = lowerer.withUndefinedArmOf(declared);
    return widened !== null && widened.kind === "union" ? widened : null;
  }
  const armed = lowerer.withUndefinedArm(declared);
  return armed.kind === "union" ? armed : null;
}

/** The static accessor `info.name` resolves: the nearest class at or above
 * `info` that declares a static property of that name, when the
 * declaration is an accessor (collected as the static methods `get:name`
 * and `set:name`). A getter without a setter, or a setter without a
 * getter, is the whole property: it hides an inherited half. Null when a
 * declaration of another kind is nearer, the accessor did not collect, or
 * nothing declares the name. */
export function findStaticAccessorOn(
  info: ClassInfo | null,
  name: string,
): { declarer: ClassInfo; get: boolean; set: boolean } | null {
  const c = staticDeclarerOf(info, name);
  if (!c) return null;
  const get = c.staticMethods?.has(`get:${name}`) === true;
  const set = c.staticMethods?.has(`set:${name}`) === true;
  return get || set ? { declarer: c, get, set } : null;
}

/** The classes a `super` member names inside a static member's body: the
 * base of the class the body is declared in, where the lookup starts, and
 * the receiver the body was specialized for, which stays `this` in the
 * member it reaches. Null outside such a body. */
function staticSuperContext(
  lowerer: Lowerer,
  node: ts.Node,
): { base: ClassInfo; receiver: ClassInfo } | null {
  // The member `super` belongs to: the nearest function that binds its own
  // `this` (arrows inherit it). Only a static method or accessor qualifies.
  let member: ts.Node | undefined = node.parent;
  while (member && (!ts.isFunctionLike(member) || ts.isArrowFunction(member)))
    member = member.parent;
  if (
    !member ||
    !(ts.isMethodDeclaration(member) || ts.isAccessor(member)) ||
    ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) !== true
  )
    return null;
  const self = lowerer.resolveThis();
  if (self?.type.kind !== "classval") return null;
  const receiver = lowerer.classes.get(self.type.className);
  const owner = member.parent;
  const declarer =
    owner && (ts.isClassDeclaration(owner) || ts.isClassExpression(owner))
      ? lowerer.classes.get(lowerer.classNamer(owner))
      : undefined;
  if (!receiver || !declarer?.base) return null;
  return { base: declarer.base, receiver };
}

/** `super.x` in a static member: the base class's static `x`, read with the
 * current receiver as `this`. Null outside a static member. */
export function lowerStaticSuperRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  loc: SrcLoc,
): IrExpr | null {
  const context = staticSuperContext(lowerer, expr);
  if (!context) return null;
  const name = expr.name.text;
  const accessor = findStaticAccessorOn(context.base, name);
  if (accessor?.get) {
    const target = staticMethodFunctionFor(
      lowerer,
      expr,
      context.receiver,
      `get:${name}`,
      context.base,
    );
    if (target) {
      if (!target.receiverDependent) lowerer.noteEdge(target.fn);
      return { kind: "call", callee: target.fn, args: [], type: target.ret, loc };
    }
  }
  const found = accessor ? null : findStaticOn(lowerer, context.base, name);
  if (found?.field !== undefined)
    return staticFieldReadValue(
      lowerer,
      context.base,
      name,
      { declarer: found.declarer, field: found.field },
      loc,
    );
  lowerer.unsupported(
    "SC1090",
    expr,
    `reading 'super.${name}' in a static member (static fields and getters of the base class compile)`,
  );
}

/** `super.m(args)` in a static member: the base class's static method,
 * called with the current receiver as `this`. Null outside a static
 * member. */
export function lowerStaticSuperCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  memberName?: string,
): IrExpr | null {
  const context = staticSuperContext(lowerer, access);
  if (!context) return null;
  const name = memberName ?? (ts.isPropertyAccessExpression(access) ? access.name.text : "");
  const loc = locOf(call);
  const target = staticMethodFunctionFor(lowerer, call, context.receiver, name, context.base);
  if (!target) {
    lowerer.unsupported(
      "SC1090",
      call,
      `calling 'super.${name}' in a static member (plain static methods of the base class compile)`,
    );
  }
  if (!target.receiverDependent) lowerer.noteEdge(target.fn);
  return {
    kind: "call",
    callee: target.fn,
    args: lowerer.completeArgs(call.arguments.nodes, target.params, loc, call),
    type: target.ret,
    loc,
  };
}

/** A read of the static accessor `name` through the class `receiver`
 * exactly: the getter's call, with `receiver` as its `this`. Null when the
 * name is not an accessor there. */
export function staticAccessorRead(
  lowerer: Lowerer,
  receiver: ClassInfo,
  name: string,
  site: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  const accessor = findStaticAccessorOn(receiver, name);
  if (!accessor) return null;
  if (!accessor.get) {
    const display = name.startsWith("%symbol:") ? symbolFieldDisplayName(name) : name;
    lowerer.unsupported(
      "SC1090",
      site,
      `reading the static '${display}' of class '${accessor.declarer.def.jsName ?? accessor.declarer.def.name}', which declares a setter and no getter (the read is undefined in JavaScript)`,
    );
  }
  const target = staticMethodFunctionFor(lowerer, site, receiver, `get:${name}`);
  if (!target) return null;
  if (!target.receiverDependent) lowerer.noteEdge(target.fn);
  return { kind: "call", callee: target.fn, args: [], type: target.ret, loc };
}

/** A write of the static accessor `name` through the class `receiver`
 * exactly: the setter's call over `value`. Null when the name is not an
 * accessor there. */
export function staticAccessorWrite(
  lowerer: Lowerer,
  receiver: ClassInfo,
  name: string,
  value: ts.Expression,
  site: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  const accessor = findStaticAccessorOn(receiver, name);
  if (!accessor) return null;
  if (!accessor.set) {
    lowerer.unsupported(
      "SC1090",
      site,
      `assigning the static '${name}' of class '${accessor.declarer.def.jsName ?? accessor.declarer.def.name}', which declares a getter and no setter (a TypeError in JavaScript)`,
    );
  }
  const target = staticMethodFunctionFor(lowerer, site, receiver, `set:${name}`);
  if (!target) return null;
  if (!target.receiverDependent) lowerer.noteEdge(target.fn);
  return {
    kind: "call",
    callee: target.fn,
    args: [lowerer.lowerExprExpecting(value, target.params[0]!.type)],
    type: target.ret,
    loc,
  };
}

/** A write of the static accessor `name` through the class `receiver`
 * over an ALREADY-LOWERED value (a compound assignment's computed
 * result). Null when the name is not an accessor there. */
export function staticAccessorWriteValue(
  lowerer: Lowerer,
  receiver: ClassInfo,
  name: string,
  value: IrExpr,
  site: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  const accessor = findStaticAccessorOn(receiver, name);
  if (!accessor) return null;
  if (!accessor.set) {
    lowerer.unsupported(
      "SC1090",
      site,
      `assigning the static '${name}' of class '${accessor.declarer.def.jsName ?? accessor.declarer.def.name}', which declares a getter and no setter (a TypeError in JavaScript)`,
    );
  }
  const target = staticMethodFunctionFor(lowerer, site, receiver, `set:${name}`);
  if (!target) return null;
  if (!target.receiverDependent) lowerer.noteEdge(target.fn);
  return {
    kind: "call",
    callee: target.fn,
    args: [lowerer.coerceInto(site, value, target.params[0]!.type)],
    type: target.ret,
    loc,
  };
}

/** A static accessor of a program class named through the class itself
 * (`C.x`, or `this.x` in a static member) as an assignable target for an
 * in-place update: its getter serves the read and its setter the write,
 * with the class (or the subclass receiver) as `this`. The placeholder
 * `obj` carries no receiver — updates save it like any other target's.
 * Null when the name is not a static accessor of an exactly known class,
 * or its setter cannot lower (the ordinary paths report those). */
export function staticAccessorFieldTarget(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): FieldTarget | null {
  if (access.questionDotToken || ts.isPrivateIdentifier(access.name)) return null;
  return staticAccessorFieldTargetForName(lowerer, access.expression, access.name.text, access);
}

/** `staticAccessorFieldTarget` for a name spelled outside a dot access —
 * `C["x"]` or `C[key]` with a literal key. */
export function staticAccessorFieldTargetForName(
  lowerer: Lowerer,
  receiverNode: ts.Expression,
  name: string,
  site: ts.Node,
): FieldTarget | null {
  if (!ts.isIdentifier(receiverNode) && receiverNode.kind !== ts.SyntaxKind.ThisKeyword)
    return null;
  const info = lowerer.exactClassOfReceiver(receiverNode);
  if (!info) return null;
  const accessor = findStaticAccessorOn(info, name);
  if (!accessor?.set) return null;
  const setter = staticMethodFunctionFor(lowerer, site, info, `set:${name}`);
  if (!setter) return null;
  return {
    container: "staticAccessor",
    obj: { kind: "numLit", value: 0, type: F64, loc: locOf(site) },
    className: info.def.name,
    field: name,
    fieldType: setter.params[0]!.type,
  };
}

/** The nearest GENERIC static declaration of `name` at/above `info` —
 * findStaticOn's twin over the genericStatics tables. */
export function findGenericStaticOn(
  lowerer: Lowerer,
  info: ClassInfo | null,
  name: string,
): { declarer: ClassInfo; info: GenericFnInfo } | null {
  const c = staticDeclarerOf(info, name);
  const gs = c?.genericStatics?.get(name);
  return c && gs ? { declarer: c, info: gs } : null;
}

/** A static METHOD taken as a value: the zero-capture closure over its
 * module function — the declared-function-as-value rule verbatim
 * (interned by the backend, so `C.m === C.m` holds). */
function staticMethodValue(
  lowerer: Lowerer,
  declarer: ClassInfo,
  name: string,
  sig: { params: ParamShape[]; ret: IrType },
  blame: ts.Expression,
  loc: SrcLoc,
): IrExpr {
  const reflected = reflectedClassStaticMethodValue(lowerer, declarer, name);
  if (reflected) return reflected;
  const fnName = `%${declarer.def.name}.static:${name}`;
  lowerer.noteEdge(fnName);
  // The value is the method, so a box of it that has no static name (the
  // method held in an array, a record or a union and then printed or asked
  // for its `name`) answers the key the method is declared under, which is
  // an identifier or a private name here (function-names.ts).
  lowerer.objectMethodNames.set(fnName, name);
  const funcType: IrType = {
    kind: "func",
    params: sig.params.filter((p) => p.mode !== "dynRest").map((p) => p.type),
    ret: sig.ret,
    ...(sig.params.some((p) => p.mode === "dynRest") ? { rest: true as const } : {}),
  };
  lowerer.requireExactArityValue(blame, blame, sig.params, funcType);
  return { kind: "closure", fnName, captures: [], type: funcType, loc };
}

/** The class itself taken as a VALUE (`const X = C`, an argument, an
 * array element, a class expression's result): the classRef over the
 * per-class immortal class object. The construct thunk needs a thunk-
 * shaped constructor, so classes whose construction is libCall-shaped —
 * the runtime-provided builtins and anything inheriting a builtin
 * constructor (Error/EventEmitter/stream chains complete their `new`
 * by special rules) — are named fences here. The constructor edge is
 * noted at every classRef: a value can always be constructed through. */
export function classValueRef(lowerer: Lowerer, info: ClassInfo, blame: ts.Node): IrExpr {
  const display = info.def.name.replace(/^%|^%m\d+\./, "");
  fenceDecorationThrows(lowerer, info, blame);
  if (info.localClass && ts.isIdentifier(blame)) {
    let stored = lowerer.resolveLocal(blame);
    // A reference from a function hoisted above the class statement.
    if (!stored) {
      const symbol = lowerer.resolveValueSymbol(blame);
      if (symbol && predeclareForwardClass(lowerer, symbol)) stored = lowerer.resolveLocal(blame);
    }
    if (stored)
      return lowerer.coerceToExpected(
        { kind: "varRef", localId: stored.id, type: stored.type, loc: locOf(blame) },
        { kind: "classval", className: info.def.name },
      );
  }
  if (info.localClass && blame.kind === ts.SyntaxKind.ThisKeyword) {
    // `this` in a static member names that evaluation's class value: the
    // static field initializer and block contexts bind it (ctx.thisLocal),
    // a static method or accessor receives it as param 0. Either way the
    // binding IS the class value the member reads through.
    const stored = lowerer.resolveThis(blame);
    if (stored)
      return lowerer.coerceToExpected(
        { kind: "varRef", localId: stored.id, type: stored.type, loc: locOf(blame) },
        { kind: "classval", className: info.def.name },
      );
  }
  if (info.localClass && !ts.isClassExpression(blame) && !ts.isClassDeclaration(blame)) {
    lowerer.unsupported("SC1090", blame, "named self references inside function-local classes");
  }
  if (info.generic) {
    // `Box` as a value, the uninstantiated FAMILY: its erased
    // instantiation's class object (erasedGenericClassType), the one class
    // JavaScript holds whatever the type arguments. Instantiation
    // expressions (`Box<number>`) keep their own instantiation.
    const erased = info.decl ? erasedGenericClassType(lowerer, info.decl) : null;
    const erasedInfo =
      erased?.kind === "object"
        ? (lowerer.classes.get(erased.className) ??
          lowerer.flushDeferredClass(erased.className) ??
          undefined)
        : undefined;
    if (erasedInfo && !erasedInfo.generic) return classValueRef(lowerer, erasedInfo, blame);
    lowerer.unsupported(
      "SC1090",
      blame,
      `generic classes as values ('typeof ${display}' keeps the type parameter — instantiation expressions ('${display}<number>') and concrete constructor-typed slots compile)`,
    );
  }
  if (info.builtinError || info.builtinEmitter || info.builtinStream !== undefined) {
    if (info.valueCtorParams === undefined) {
      lowerer.unsupported(
        "SC1090",
        blame,
        `builtin classes as values ('${display}' is runtime-provided — reference program-declared classes instead)`,
      );
    }
    defineClassValueConstruct(lowerer, info);
    return {
      kind: "classRef",
      className: info.def.name,
      type: { kind: "classval", className: info.def.name },
      loc: locOf(blame),
    };
  }
  // Classes extending EventEmitter or a stream class construct through
  // their own (or synthesized) `%C.constructor`, whose super call runs the
  // runtime initializer, so the class object's construct thunk serves them
  // like any program class. EventTarget subclasses keep the refusal.
  if (eventTargetRootOf(info) !== null) {
    lowerer.unsupported(
      "SC1090",
      blame,
      `classes extending builtin bases as values ('${display}' inherits a runtime-provided constructor)`,
    );
  }
  lowerer.noteEdge(`%${info.def.name}.constructor`);
  return {
    kind: "classRef",
    className: info.def.name,
    type: { kind: "classval", className: info.def.name },
    loc: locOf(blame),
  };
}

/** Notes a runtime-provided class whose value is named, widened to, or
 * constructed through (a no-op for program classes, whose constructor is
 * their own). runtimeClassConstructs defines `%C.construct` for the
 * noted classes the finished module still references. */
export function defineClassValueConstruct(lowerer: Lowerer, info: ClassInfo): void {
  if (!info.def.runtime || info.valueCtorParams === undefined) return;
  lowerer.noteEdge(classValueConstructor(info.def).fn);
  lowerer.runtimeClassValues.set(info.def.name, info);
}

/** The `%C.construct` functions of the noted runtime classes that a
 * classRef, newValue or classval upcast in `functions` names. Lowering can
 * name a class speculatively and discard the expression, so the finished
 * functions decide. */
export function runtimeClassConstructs(lowerer: Lowerer, functions: IrFunction[]): IrFunction[] {
  if (lowerer.runtimeClassValues.size === 0) return [];
  const used = new Set<string>();
  const note = (type: IrType): void => {
    if (type.kind === "classval" && lowerer.runtimeClassValues.has(type.className))
      used.add(type.className);
  };
  const visitor = {
    expr: (e: IrExpr): boolean => {
      if (e.kind === "classRef") note(e.type);
      else if (e.kind === "newValue") note(e.callee.type);
      else if (e.kind === "upcast") {
        note(e.type);
        note(e.value.type);
      }
      return true;
    },
    stmt: (): boolean => true,
  };
  for (const fn of functions) everyStmtList(fn.body, visitor);
  return [...used]
    .sort()
    .map((name) => runtimeClassConstruct(lowerer.runtimeClassValues.get(name)!));
}

/** `%C.construct` for a runtime-provided class value: the thunk's target,
 * which builds the instance through the runtime constructor the direct
 * `new C(...)` uses (emitter.new, a stream's .newDyn without options,
 * error.newOptions). */
function runtimeClassConstruct(info: ClassInfo): IrFunction {
  const params = info.valueCtorParams ?? [];
  const name = classValueConstructor(info.def).fn;
  const loc = info.def.loc;
  const type: IrType = { kind: "object", className: info.def.name };
  const ids = params.map((_, i) => `a${i}.0`);
  const args = ids.map((id) => varRef(id, DYN, loc));
  let fn: IrLibFn = "error.newOptions";
  if (info.def.name === "%AssertionError") fn = "assert.errorNew";
  else if (info.builtinEmitter) fn = "emitter.new";
  else if (info.builtinStream !== undefined) {
    fn = `${streamCtorShape(info.def.name).fn}.newDyn` as IrLibFn;
    args.push(dynUndefinedExpr(loc));
  }
  return {
    name,
    params: params.map((shape, i) => ({ localId: ids[i]!, name: `a${i}`, type: shape.type })),
    returnType: type,
    locals: params.map((shape, i) => ({
      id: ids[i]!,
      name: `a${i}`,
      type: shape.type,
      mutable: false,
    })),
    body: [{ kind: "return", value: { kind: "libCall", fn, args, type, loc }, loc }],
    loc,
  };
}

/** The constructor parameters construction through a class value completes
 * against: a program class's constructor, or a runtime class's
 * `%C.construct`. */
function classValueParams(info: ClassInfo): ParamShape[] {
  return info.def.runtime ? (info.valueCtorParams ?? info.ctorParams) : info.ctorParams;
}

/** Constructor-ABI equality — the classval widening rule: a classval(D)
 * value may flow into a classval(C) slot only when D's completed
 * constructor signature equals C's (same count, modes, and ABI types),
 * which is what keeps newValue completion against C's one signature
 * sound for every value legally in the slot. */
export function ctorAbiEquals(lowerer: Lowerer, sub: ClassInfo, sup: ClassInfo): boolean {
  const a = classValueParams(sub);
  const b = classValueParams(sup);
  return (
    a.length === b.length &&
    a.every((p, i) => p.mode === b[i]!.mode && typeEquals(p.type, b[i]!.type))
  );
}

/** `C.x += v`, `C.x++` and `C.x ??= v` on a static accessor: the property
 * has no storage to update in place, and the read-then-write through its
 * getter and setter has no lowering yet. */
export function fenceStaticAccessorUpdate(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): void {
  if (
    access.questionDotToken ||
    (!ts.isIdentifier(access.expression) && access.expression.kind !== ts.SyntaxKind.ThisKeyword)
  )
    return;
  const info = lowerer.exactClassOfReceiver(access.expression);
  if (info && findStaticAccessorOn(info, access.name.text)) {
    lowerer.unsupported(
      "SC1090",
      access,
      `updating the static accessor '${access.name.text}' in place (read it and assign the result)`,
    );
  }
}

/** Writable storage for an own static field named through its exact class.
 * Inherited writes create a new subclass property in JS, so they must not
 * update the declaring class's global. */
export function staticFieldWriteTarget(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): { id: string; type: IrType } | null {
  if (
    access.questionDotToken ||
    (!ts.isIdentifier(access.expression) && access.expression.kind !== ts.SyntaxKind.ThisKeyword)
  )
    return null;
  const info = lowerer.exactClassOfReceiver(access.expression);
  if (!info) return null;
  // A static accessor has no storage to update in place: updates that can
  // lower read its getter and write its setter (staticAccessorFieldTarget);
  // the others keep the named refusal.
  const accessor = findStaticAccessorOn(info, access.name.text);
  if (accessor) {
    if (accessor.set && staticAccessorFieldTarget(lowerer, access) === null)
      fenceStaticAccessorUpdate(lowerer, access);
    return null;
  }
  const found = lowerer.findStaticOn(info, access.name.text);
  if (!found?.field) return null;
  if (found.declarer !== info) {
    lowerer.unsupported(
      "SC1090",
      access,
      `assigning the inherited static '${access.name.text}' through a subclass name (JS creates an OWN property on the subclass — assign through '${found.declarer.def.jsName ?? found.declarer.def.name}' instead)`,
    );
  }
  if (found.field.readonly) {
    lowerer.unsupported("SC1090", access, `assigning the readonly static '${access.name.text}'`);
  }
  return { id: found.field.globalId, type: found.field.type };
}

/** `C.x` where C is a class declared in the program and x a static
 * member of its chain: field reads are the module global, static
 * methods become interned closures, and `.name` folds to the class's
 * compile-time name. Null for everything else — unresolved members
 * fall through to the ordinary chain so the static fence or the
 * generic member rejection names the site. */
export function lowerStaticFieldRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.name.text === "prototype") return null;
  if (expr.questionDotToken) return null;
  const info = staticReceiverClass(lowerer, expr.expression);
  if (!info) return null;
  return lowerClassStaticRead(lowerer, info, expr.name.text, expr.expression, expr);
}

/** The class a static member read through `receiver` reads exactly: the
 * class a name binds (directly, through a require binding, or through a
 * const alias), or null. */
export function staticReceiverClass(lowerer: Lowerer, receiver: ts.Expression): ClassInfo | null {
  if (
    !ts.isIdentifier(receiver) &&
    receiver.kind !== ts.SyntaxKind.ThisKeyword &&
    exactClassOfReceiver(lowerer, receiver) === null
  )
    return null;
  const symbol = ts.isIdentifier(receiver) ? lowerer.resolveValueSymbol(receiver) : null;
  const info =
    (symbol ? lowerer.classBySymbol.get(symbol) : undefined) ??
    // A require binding over `module.exports = class {…}` (the alias
    // lands on the expression's own symbol): resolve/collect on demand,
    // or `C.name` below would fall through to paths that answer for
    // stdlib globals instead of this class.
    propertyAssignedClassInfoOf(lowerer, symbol) ??
    exactClassOfReceiver(lowerer, receiver) ??
    undefined;
  if (!info) return null;
  // A decorated name that can REBIND (a replacing decorator): the
  // receiver is the decoration result, not the declaration — fall
  // through to the through-a-VALUE paths (lowerClassValueProperty),
  // whose devirtualization and .name rules answer for every legal
  // runtime value.
  if (info.classDecorators?.valueGlobalId !== undefined) return null;
  return info;
}

/** The static member `name` of `info` read through `receiver` (an exact
 * reference to the class, see staticReceiverClass): `C.name` for the
 * property access `site`, or a destructuring element over `C` whose
 * initializer is `site`. Null when the class has no such member. */
export function lowerClassStaticRead(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  receiver: ts.Expression,
  site: ts.Expression,
): IrExpr | null {
  const loc = locOf(site);
  checkRefusedStaticUse(lowerer, info, name, site);
  const found = findStaticOn(lowerer, info, name);
  // A Date static read as a value through a class declared `extends Date`:
  // the statics lower only as calls.
  if (
    !found &&
    dateRootOf(info) &&
    ["now", "parse", "UTC"].includes(name) &&
    !(ts.isCallExpression(site.parent) && site.parent.expression === site)
  )
    lowerer.noLowering(`Date.${name} read through a class that extends Date`, site);
  // A statically known member that the class value's table does not carry
  // (a class whose only runtime static is its `Symbol.hasInstance` hook)
  // reads its own storage, as it would without the hook. Reflection on the
  // class or a subclass replaces any static, fields included: the table is
  // the live answer then.
  const reflective = classValueStaticReadsLiveTable(lowerer, info, found?.declarer ?? null);
  if (
    hasRuntimeStatics(info) &&
    (!found?.field || reflective) &&
    !name.startsWith("#") &&
    (!found || runtimeStaticDefines(lowerer, info, name) || reflective)
  )
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(classValueRef(lowerer, info, receiver), DYN),
      key: { kind: "strLit", value: name, type: STRING, loc },
      type: DYN,
      loc,
    };
  // A #private static resolves only through the DECLARING class's own
  // name: in JS the brand lives on that one constructor object, so
  // `D.#s` (a subclass receiver) throws Node's TypeError instead of
  // reaching up the chain — reported as SC1090 instead of resolved.
  if (found && name.startsWith("#") && found.declarer !== info) {
    lowerer.unsupported(
      "SC1090",
      site,
      `reading the private static '${name}' through the subclass '${info.def.name.replace(/^%|^%m\d+\./, "")}' (JS brands the declaring class object alone — Node throws a TypeError here; spell the declaring class's name)`,
    );
  }
  // A static accessor: the getter runs with this class as its `this`.
  {
    const viaGetter = staticAccessorRead(lowerer, info, name, site, loc);
    if (viaGetter) return viaGetter;
  }
  if (found?.field !== undefined) {
    const value = staticFieldReadValue(
      lowerer,
      info,
      name,
      { declarer: found.declarer, field: found.field },
      loc,
    );
    // A widened field holds the value the program wrote, which the
    // annotation does not describe; narrowing to the annotation would
    // convert it back.
    return found.field.runtimeOptional ||
      found.field.widened ||
      !ts.isPropertyAccessExpression(site)
      ? value
      : lowerer.maybeNarrow(value, site);
  }
  if (found) {
    return staticMethodValue(lowerer, found.declarer, name, found.method, site, loc);
  }
  // A GENERIC static method as a VALUE: the pinned-value rule verbatim
  // (lowerGenericFnValue) — a slot spelling one concrete signature names
  // an instance, an unpinned reference fences by name.
  {
    const gfound = findGenericStaticOn(lowerer, info, name);
    if (gfound) return lowerer.lowerGenericFnValue(site, gfound.info);
  }
  // `C.name` — the JS-observable class name, a compile-time constant on
  // the direct spelling (tsc rejects user statics named `name`, so the
  // chain above can never shadow it in TypeScript sources). A class of an
  // import cycle reads it from its class object instead, whose reference
  // checks the class's initialization (checkCycleBindingAccesses).
  if (name === "name" && info.def.jsName !== undefined) {
    if (lowerer.classInitFlags.get(info.def.name)?.cycle === true)
      return {
        kind: "libCall",
        fn: "class.name",
        args: [classValueRef(lowerer, info, receiver)],
        type: STRING,
        loc,
      };
    return { kind: "strLit", value: info.def.jsName, type: STRING, loc };
  }
  if (info.callableBase)
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(classValueRef(lowerer, info, receiver), DYN),
      key: { kind: "strLit", value: name, type: STRING, loc },
      type: DYN,
      loc,
    };
  const data = classStaticDataFor(lowerer, info, name, loc);
  if (data) {
    const value: IrExpr = {
      kind: "dynKeyGet",
      value: data,
      key: { kind: "strLit", value: name, type: STRING, loc },
      type: DYN,
      loc,
    };
    // JavaScript often assigns public statics after the class declaration.
    // Their storage stays mutable and checked, while reads retain the
    // checker's concrete type instead of losing the method receiver.
    const type = isJsSourceFile(ts.getSourceFileOfNode(site))
      ? null
      : lowerer.mapTypeOf(lowerer.typeOf(site));
    return type ? lowerer.coerceToExpected(value, type) : value;
  }
  return null;
}

/** NamedEvaluation's answer for a class expression's `.name`: its own
 * declared name, else the binding name when the expression is the
 * direct initializer of a variable declaration / the RHS of a simple
 * assignment / an object-literal property value / a default parameter —
 * "" everywhere else (array elements, call arguments). Verified against
 * Node for each shape. */
function namedEvaluationName(expr: ts.ClassLikeDeclaration): string {
  if (expr.name) return expr.name.text;
  let p: ts.Node | undefined = expr.parent;
  while (ts.isParenthesizedExpression(p)) p = p.parent;
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer !== undefined)
    return p.name.text;
  if (
    ts.isBinaryExpression(p) &&
    p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(p.left)
  )
    return p.left.text;
  if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) return p.name.text;
  if (ts.isParameter(p) && ts.isIdentifier(p.name)) return p.name.text;
  // A destructuring default: `const [c = class {}] = []` and
  // `({ c = class {} } = o)` name the class after the bound identifier. An
  // array-literal element that is not a pattern element stays unnamed.
  if (ts.isBindingElement(p) && p.initializer !== undefined && ts.isIdentifier(p.name))
    return p.name.text;
  if (
    ts.isShorthandPropertyAssignment(p) &&
    p.objectAssignmentInitializer !== undefined &&
    ts.isIdentifier(p.name)
  )
    return p.name.text;
  return "";
}

/** Each evaluation of a function-local class creates fresh private names,
 * while the compiled class shares one layout across evaluations. A
 * JavaScript class's prototype methods are closures per evaluation, so the
 * names agree when every private member is an instance field and every use
 * is on `this` (privateNamesOnlyOnThis): native methods only run on their
 * own evaluation's instances, and the closures, which receive any `this`,
 * check the receiver's evaluation against the class's own binding
 * (private-brands.ts), so the class must be a named declaration (undici's
 * webidl FastIterableIterator). The checker rejects writes to that binding. */
function localPrivateFieldsAgree(expr: ts.ClassLikeDeclaration): boolean {
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr)) || !ts.isClassDeclaration(expr) || !expr.name)
    return false;
  if (
    expr.members.nodes.some(
      (member) =>
        member.name !== undefined &&
        ts.isPrivateIdentifier(member.name) &&
        !ts.isPropertyDeclaration(member),
    )
  )
    return false;
  return privateNamesOnlyOnThis(expr);
}

/** Every private name is used only on `this` inside the class's own instance
 * members (`this.#x`, `#x in this`), outside nested classes and non-arrow
 * functions, and the class has no static members that could hand instances
 * across evaluations. */
function privateNamesOnlyOnThis(expr: ts.ClassLikeDeclaration): boolean {
  let ok = true;
  for (const member of expr.members.nodes) {
    if (ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) return false;
    ts.walkPreorder(member, (node) => {
      if (!ok) return "stop";
      // A nested class or non-arrow function rebinds `this`: any private
      // name inside it disqualifies.
      if (
        node !== member &&
        (ts.isClassDeclaration(node) ||
          ts.isClassExpression(node) ||
          ts.isFunctionExpression(node) ||
          ts.isFunctionDeclaration(node))
      ) {
        ts.walkPreorder(node, (inner) => {
          if (ts.isPrivateIdentifier(inner)) ok = false;
          return ok ? undefined : "stop";
        });
        return "skip";
      }
      if (ts.isPrivateIdentifier(node)) {
        const parent = node.parent;
        const onThis =
          parent === member ||
          (ts.isPropertyAccessExpression(parent) &&
            parent.name === node &&
            parent.expression.kind === ts.SyntaxKind.ThisKeyword) ||
          (ts.isBinaryExpression(parent) &&
            parent.left === node &&
            parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
            parent.right.kind === ts.SyntaxKind.ThisKeyword);
        if (!onThis) ok = false;
      }
      return undefined;
    });
    if (!ok) return false;
  }
  return true;
}

/** The heritage expression of `decl` with the parentheses `extends (…)`
 * writes around a computed base removed. */
export function computedHeritageOf(decl: ts.ClassLikeDeclaration): ts.Expression | undefined {
  let expression = extendsElementOf(decl)?.expression;
  while (expression && ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return expression;
}

/** Whether a conditional heritage's arm class declares instance behavior of
 * its own below the class the heritage is TYPED as: a constructor, instance
 * fields (parameter properties and private ones included), or methods and
 * accessors (an override is one). Node runs the selected arm's
 * initialization and dispatches its overrides; a class laid out as the
 * typed class cannot, so such an arm has no lowering. Also true for an arm
 * that is not below the typed class at all — nothing proves the two paths
 * agree. */
function armAddsInstanceBehavior(arm: ClassInfo, typed: ClassInfo): boolean {
  for (let current: ClassInfo | null = arm; current; current = current.base) {
    if (current === typed) return false;
    if (current.ctor !== null || current.fieldOrder.length > 0) return true;
    if ((current.paramProps?.length ?? 0) > 0) return true;
    if (current.methods.size > 0) return true;
    if ((current.refusedMembers?.size ?? 0) > 0) return true;
  }
  return true;
}

/** The first static member a conditional heritage's arm class redeclares
 * below the class the heritage is TYPED as, when the typed class (or a class
 * above it) also declares it: an override of an inherited static. Node reads
 * the selected arm's member through the derived class; a static read the
 * compiler resolves against the typed class cannot follow it. */
function armShadowedStatic(arm: ClassInfo, typed: ClassInfo): string | null {
  for (let current: ClassInfo | null = arm; current && current !== typed; current = current.base) {
    const own: string[] = [];
    if (current.declaredStatics) for (const name of current.declaredStatics) own.push(name);
    for (const field of current.staticFields) own.push(field.name);
    if (current.staticMethods)
      for (const key of current.staticMethods.keys())
        own.push(key.startsWith("get:") || key.startsWith("set:") ? key.slice(4) : key);
    if (current.genericStatics) for (const name of current.genericStatics.keys()) own.push(name);
    for (const name of own) if (staticDeclarerOf(typed, name) !== null) return name;
  }
  return null;
}

/** The arms a conditional heritage can select, with nested conditionals
 * (and the parentheses around them) flattened: `c1 ? A : (c2 ? B : C)`
 * selects A, B or C. A `const` bound to a conditional (`const Inner = c2 ?
 * B : C`) is the same nested choice, so it flattens too. */
function conditionalHeritageLeaves(
  lowerer: Lowerer,
  expression: ts.Expression,
  visiting = new Set<ts.Node>(),
): ts.Expression[] {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (visiting.has(expression)) return [expression];
  visiting.add(expression);
  if (ts.isIdentifier(expression)) {
    const declaration = lowerer
      .resolveValueSymbol(expression)
      ?.declarations.find(
        (decl) =>
          ts.isVariableDeclaration(decl) &&
          decl.initializer !== undefined &&
          (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0,
      );
    let initializer =
      declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    while (initializer && ts.isParenthesizedExpression(initializer))
      initializer = initializer.expression;
    if (initializer && ts.isConditionalExpression(initializer))
      return conditionalHeritageLeaves(lowerer, initializer, visiting);
    return [expression];
  }
  if (!ts.isConditionalExpression(expression)) return [expression];
  return [
    ...conditionalHeritageLeaves(lowerer, expression.whenTrue, visiting),
    ...conditionalHeritageLeaves(lowerer, expression.whenFalse, visiting),
  ];
}

/** Lowers a class's computed heritage expression once, into the base its
 * shape collection reads: a class value the class can lay out natively
 * (`computedClassBases`, keyed by the class's name), else the run-time
 * class object a lifted `%class.base.<C>` helper answers
 * (`computedCallableBases`, keyed by the declaration). The caller owns the
 * lowering context: the helper runs inside it, so the expression's side
 * effects stay at the class statement's own position. */
export function lowerComputedClassHeritage(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
  expression: ts.Expression,
  context?: FnCtx,
): void {
  let value = lowerer.lowerExpr(expression);
  // A class's instance layout is fixed when the class is lowered, so the
  // base it extends is the one class its heritage expression is TYPED as —
  // which is also the class the program types `this` and every instance
  // member through. A conditional over arms that are one class (both arms
  // the same class, or an arm whose class extends the other's) is typed as
  // that one class, so it lays out and dispatches against it — provided
  // every arm adds only a STATIC side (a static-only mixin): an arm that
  // declares instance members of its own would initialize and dispatch
  // differently on its path, which the shared layout cannot follow, and is
  // refused below (armAddsInstanceBehavior).
  //
  // A conditional over UNRELATED classes has no type the class could take
  // (the checker keeps a union, and the derived class has no member of
  // either arm), and one over values the compiler cannot name is a base
  // only the run time knows: no one layout serves such arms, so both keep
  // the diagnostic — refusing beats laying the class out as one arm and
  // reading the other arm's type through it.
  const conditional = ts.isConditionalExpression(expression);
  const known =
    conditional || value.type.kind === "dyn" ? storedClassValueType(lowerer, expression) : null;
  // Two arms naming unrelated classes have no layout their subclass could
  // take on both paths, whether the lowered value keeps the union or the
  // type mapper flattened it to one arm's class.
  const unrelatedArms =
    conditional &&
    [expression.whenTrue, expression.whenFalse].some((arm) => {
      const other = arm === expression.whenTrue ? expression.whenFalse : expression.whenTrue;
      const mine = storedClassValueType(lowerer, arm);
      const theirs = storedClassValueType(lowerer, other);
      return (
        mine?.kind === "classval" &&
        theirs?.kind === "classval" &&
        mine.className !== theirs.className &&
        !lowerer.isSubclassOf(mine.className, theirs.className) &&
        !lowerer.isSubclassOf(theirs.className, mine.className)
      );
    });
  if (conditional && (unrelatedArms || known?.kind !== "classval"))
    lowerer.unsupported(
      "SC1090",
      expression,
      "extending a conditional class value with more than one possible base class",
      "a class's instance layout is fixed when it is lowered, so its base must be one class: give both arms a common base (or a factory returning one class) and extend that",
    );
  // Related arms (one extends the other) share the type's class, but the
  // class the conditional builds at run time is the arm that ran, and only
  // the INSTANCE side can be shared: the class lays out as the class its
  // type names, so every arm must present exactly that class's instance
  // members. An arm that declares its own constructor, instance fields, or
  // methods — an override included — would have Node run that arm's
  // initialization and dispatch its overrides; laying the class out as the
  // common type cannot, so refuse instead of dropping them.
  if (conditional && known?.kind === "classval") {
    const typed = lowerer.classes.get(known.className);
    const armClasses = [expression.whenTrue, expression.whenFalse].map(
      (arm) => [arm, storedClassValueType(lowerer, arm)] as const,
    );
    // A nested conditional arm is typed as its own arms' common class, which
    // can be the typed class itself (`c1 ? Base : c2 ? Leaf : Base`) while
    // one of its arms is a subclass with instance behavior. Every class the
    // heritage can select is checked, not the nested arm's type.
    const leafClasses = conditionalHeritageLeaves(lowerer, expression).map(
      (arm) => [arm, storedClassValueType(lowerer, arm)] as const,
    );
    // Only a pair of named arms records which one ran (below), so a nested
    // conditional that can select different classes would answer
    // `instanceof` against them from the static chain, not the selection.
    const nested = [expression.whenTrue, expression.whenFalse].find(
      (arm) => conditionalHeritageLeaves(lowerer, arm).length > 1,
    );
    const leafNames = new Set(
      leafClasses.map(([, stored]) => (stored?.kind === "classval" ? stored.className : null)),
    );
    if (nested !== undefined && (leafNames.size > 1 || leafNames.has(null)))
      lowerer.unsupported(
        "SC1090",
        nested,
        "extending a nested conditional class value that selects between different classes",
        "only a single conditional records which class it selected: write one conditional over two classes",
      );
    else
      for (const [arm, stored] of leafClasses) {
        if (stored?.kind !== "classval" || stored.className === known.className) continue;
        const armInfo = lowerer.classes.get(stored.className);
        if (!typed || !armInfo || armAddsInstanceBehavior(armInfo, typed))
          lowerer.unsupported(
            "SC1090",
            arm,
            "extending a conditional class value with an arm that declares its own instance members",
            "the class takes the shape of the class its type names, so the other arm's constructor, fields and overrides would not run: give both arms that class's instance shape (a static-only mixin, or the class itself)",
          );
        else {
          const shadowed = armShadowedStatic(armInfo, typed);
          if (shadowed !== null)
            lowerer.unsupported(
              "SC1090",
              arm,
              `extending a conditional class value with an arm that overrides the inherited static '${shadowed}'`,
              "static reads through the class resolve against the class its type names, so the selected arm's override would not be read: add statics under new names, or extend one class",
            );
        }
      }
    // The class lays out as the typed class, but which class it EXTENDS is
    // the run-time selection: `instanceof` against the arms reads the
    // condition the class statement evaluated rather than the static class
    // chain. Only a pair of NAMED arms has a selection to record — a nested
    // conditional is refused above unless every arm it can take is one class,
    // and an arm the compiler cannot name keeps the static answer.
    const whenTrue = armClasses[0]![1];
    const whenFalse = armClasses[1]![1];
    if (
      whenTrue?.kind === "classval" &&
      whenFalse?.kind === "classval" &&
      whenTrue.className !== whenFalse.className &&
      !ts.isConditionalExpression(expression.whenTrue) &&
      !ts.isConditionalExpression(expression.whenFalse)
    ) {
      const className = lowerer.classNamer(decl);
      // A class the program evaluates again has a DIFFERENT base on each
      // evaluation, so one stored selection would not describe its
      // instances: the arms are recorded without one, and a test the static
      // chain cannot answer is refused (relational.ts).
      const condGlobal = perEvaluationClass(decl) ? undefined : `%g.${className}.heritageArm`;
      if (condGlobal !== undefined && !lowerer.globalsList.some((g) => g.id === condGlobal))
        lowerer.globalsList.push({
          id: condGlobal,
          name: `${className} heritage arm`,
          type: BOOL,
          mutable: false,
        });
      lowerer.computedHeritageArms.set(className, {
        arms: [whenTrue.className, whenFalse.className],
        ...(condGlobal !== undefined ? { condGlobal } : {}),
      });
    }
  }
  if (known?.kind === "classval") value = lowerer.coerceToExpected(value, known);
  // Record the selection where the heritage evaluates, so an `instanceof`
  // on any class below it can answer from the arm that ran. The ternary's
  // condition moves to a hidden local (evaluated once, in its own position);
  // its value runs into the global and the ternary reads the local.
  const recorded = lowerer.computedHeritageArms.get(lowerer.classNamer(decl));
  if (recorded?.condGlobal !== undefined) {
    const global = recorded.condGlobal;
    const hoist = (node: IrExpr): IrExpr | null => {
      if (node.kind === "ternary") {
        const loc = node.loc;
        const condition = lowerer.declareHiddenLocal("%heritageArm", BOOL);
        const read = (): IrExpr => varRef(condition.id, BOOL, loc);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: condition.id, init: node.cond, loc },
            { kind: "assign", localId: global, value: read(), loc },
          ],
          result: { ...node, cond: read() },
          type: node.type,
          loc,
        };
      }
      if (node.kind === "seqExpr") {
        const inner = hoist(node.result);
        return inner === null ? null : { ...node, result: inner };
      }
      return null;
    };
    const hoisted = hoist(value);
    // A heritage that lowered to no selectable value (`true ? Sub : Base`
    // folds to the class itself) picks its arm at compile time: the static
    // chain already names it, so nothing is recorded.
    if (hoisted === null) lowerer.computedHeritageArms.delete(lowerer.classNamer(decl));
    else value = hoisted;
  }
  const loc = locOf(expression);
  // A class DECLARATION collects its shape away from any statement, so the
  // expression it lowered in the caller's detached context travels in a
  // lifted helper the class's own position calls. A class EXPRESSION
  // evaluates in the frame that holds it: the value rides there directly.
  let atClassPosition = value;
  if (context) {
    const name = `%class.base.${lowerer.classNamer(decl)}`;
    lowerer.liftedFns.push({
      name,
      params: [],
      returnType: value.type,
      locals: context.locals,
      body: [{ kind: "return", value, loc }],
      loc,
    });
    atClassPosition = { kind: "call", callee: name, args: [], type: value.type, loc };
  }
  if (value.type.kind === "dyn" || value.type.kind === "func")
    lowerer.computedCallableBases.set(decl, atClassPosition);
  if (value.type.kind === "classval") {
    const classInfo = lowerer.classes.get(value.type.className);
    if (classInfo)
      lowerer.computedClassBases.set(lowerer.classNamer(decl), {
        value: atClassPosition,
        classInfo,
      });
  }
}

/** Collect a class expression once per enclosing specialization. A class
 * definition the program can EVALUATE more than once (perEvaluationClass:
 * a function body, a loop body, an instance initializer) allocates fresh
 * constructor objects, so identity, statics and prototype belong to that
 * evaluation; definitions evaluated once use immortal templates. Static
 * initialization remains limited to whole top-level initializers, where
 * pendingClassExprInits preserves its evaluation point. */
export function lowerClassExpressionInfo(
  lowerer: Lowerer,
  expr: ts.ClassLikeDeclaration,
): ClassInfo {
  const cached = lowerer.exprClassInfoByName.get(lowerer.classNamer(expr));
  if (cached) return cached;
  // Reentrancy guard: heritage resolution can DEMAND another class
  // expression's collection (extends through property assignments —
  // propertyAssignedClassInfoOf), so a cyclic base chain would re-enter
  // its own collection here. The tsc gate rejects every such cycle it
  // can see (TS2506/TS2303 — direct, indirect, and cross-file require
  // cycles all probed); this fence is the backstop that turns anything
  // it misses into a diagnostic instead of a stack overflow.
  if (lowerer.collectingExprClasses.has(expr)) {
    lowerer.unsupported(
      "SC1090",
      expr,
      "class expressions whose extends chain re-enters their own collection (a cyclic base through property assignments)",
    );
  }
  for (
    let p: ts.Node | undefined = expr.parent;
    p !== undefined && !ts.isSourceFile(p);
    p = p.parent
  ) {
    if (ts.isClassStaticBlockDeclaration(p)) {
      lowerer.unsupported("SC1090", expr, "class expressions inside static blocks");
    }
  }
  // A base with no prototype of its own throws at the definition under Node,
  // and that throw happens wherever the class statement evaluates, so the
  // refusal is raised before the shape is built.
  for (const clause of expr.heritageClauses?.nodes ?? []) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    const element = clause.types.nodes[0];
    const base = element === undefined ? undefined : (element.expression as ts.Expression);
    if (base !== undefined && namesNonConstructorBuiltinBase(lowerer, base))
      lowerer.unsupportedTypeError(
        "SC1090",
        element ?? expr,
        builtinSubclassRefusal(ts.getTextOfNode(base)),
      );
  }
  const local = perEvaluationClass(expr);
  // Parameter decorators ride a member's decoration event; a function-local
  // class has none, so they would silently never run. Count them with the
  // member decorators the refusal below covers.
  const memberHasParameterDecorators = (member: ts.ClassElement): boolean =>
    (
      (member as { parameters?: ts.NodeArray<ts.ParameterDeclaration> }).parameters?.nodes ?? []
    ).some((parameter) =>
      ((parameter as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []).some(
        (modifier) => modifier.kind === ts.SyntaxKind.Decorator,
      ),
    );
  if (
    local &&
    expr.members.nodes.some((member) => member.name && ts.isPrivateIdentifier(member.name)) &&
    !localPrivateFieldsAgree(expr)
  ) {
    lowerer.unsupported("SC1090", expr, "function-local classes with private brands");
  }
  if (
    local &&
    (expr.typeParameters?.nodes.length ||
      decoratorNodesOf(expr).length ||
      expr.members.nodes.some(
        (member) =>
          decoratorNodesOf(member).length ||
          memberHasParameterDecorators(member) ||
          (!isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
            ts.isClassStaticBlockDeclaration(member)) ||
          (ts.isMethodDeclaration(member) && member.typeParameters?.nodes.length),
      ))
  ) {
    // Static members OTHER than blocks lower over the class value's own
    // property table, which every evaluation of the definition builds; a
    // block's body would need the same receiver, and its `this` rules are
    // the ones a declaration-level block has.
    lowerer.unsupported(
      "SC1090",
      expr,
      "function-local classes with static blocks, decorators, or generic members",
    );
  }
  // An Array subclass's methods build their results through the class's
  // species helper, which constructs the class by name; a function-local
  // class is constructed from the class value of its evaluation.
  // An Array subclass declared inside a function is constructed from the
  // class value its evaluation stored on the receiver the species is built
  // from (array-classes.ts), so its methods and constructor work like a
  // module-level class's.
  lowerer.collectingExprClasses.add(expr);
  try {
    // Heritage the class statement evaluates itself: a base chosen at run
    // time (a conditional or a local class value) collects after its
    // expression lowers, and a factory call whose base only a function
    // body can name. A TOP-LEVEL class expression evaluates once at its
    // statement, so only a conditional needs the same treatment there.
    const heritage = computedHeritageOf(expr);
    const conditional = heritage !== undefined && ts.isConditionalExpression(heritage);
    // A heritage expression names the base VALUE. Lowering it here (rather
    // than letting the factory hook assign it under the syntactic base
    // type) is what makes the class the selected value's class: its statics,
    // members and `instanceof` all follow the value, not the type the
    // heritage was written against.
    const valued = conditional || (heritage !== undefined && ts.isCallExpression(heritage));
    if (
      (local || valued) &&
      lowerer.fnStack.length > 0 &&
      !lowerer.computedClassBases.has(lowerer.classNamer(expr))
    ) {
      if (
        heritage &&
        (conditional ||
          (ts.isCallExpression(heritage) && !builtinRequireBaseOf(lowerer, heritage)) ||
          (ts.isIdentifier(heritage) &&
            (lowerer.peekLocal(heritage) ?? lowerer.globalOf(heritage)) != null))
      )
        lowerComputedClassHeritage(lowerer, expr, heritage);
    }
    lowerer.collectClassShapeInner(expr, namedEvaluationName(expr));
  } finally {
    lowerer.collectingExprClasses.delete(expr);
  }
  const info = lowerer.classes.get(lowerer.classNamer(expr));
  if (!info) throw new PoisonError(); // collection poisoned and reported
  if (local) {
    info.def.localCaptures = [];
    info.def.fields.push({
      name: `%classEnvironment:${info.def.name}`,
      type: { kind: "classval", className: info.def.name },
    });
    info.localClass = { context: null, bodies: new Map(), captureSources: [], ready: false };
    if (info.base?.localClass) {
      const baseExpression = extendsElementOf(expr)?.expression;
      if (baseExpression) info.localClass.baseExpression = baseExpression;
    }
  }
  lowerer.exprClassInfoByName.set(info.def.name, info);
  lowerer.exprClasses.push(info);
  lowerer.onExprClassCollected?.(info);
  // Static field initializers and static blocks run when the class
  // expression EVALUATES. The supported positions evaluate exactly once,
  // at the top-level statement containing the expression — the pending
  // buffer lands them immediately before that statement (lowerFileInit
  // drains it), which is JS's order for whole-initializer positions.
  // Anything subtler (multi-declarator statements, arguments evaluated
  // after other side effects) is a named fence, never a reordering.
  if (
    !local &&
    (info.callableBase ||
      info.def.baseValueGlobal ||
      info.runtimeStatics ||
      info.staticFields.length > 0 ||
      (info.staticBlocks?.length ?? 0) > 0)
  ) {
    if (staticsEvaluationStatementOf(expr, inertReadOf(lowerer)) === null) {
      lowerer.unsupported(
        "SC1090",
        expr,
        "class expressions with static initializers or static blocks outside a whole-initializer position (their declaration-time code must run exactly where the expression evaluates — bind the class in its own top-level `const C = class …` statement)",
      );
    }
  }
  return info;
}

/** True when a named class expression's body refers to the class value by
 * its own name (`class Box { static of() { return new Box(); } }`, a
 * shorthand property `{ Box }` included); type annotations naming it
 * (`again(): Box`) do not count. */
function classExpressionNamesItself(lowerer: Lowerer, expr: ts.ClassExpression): boolean {
  const name = expr.name;
  if (!name) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(name);
  if (!symbol) return false;
  let found = false;
  for (const member of expr.members.nodes) {
    ts.walkPreorder(member, (n) => {
      if (found || ts.isTypeNode(n)) return "skip";
      if (ts.isIdentifier(n) && n.text === name.text && identifierReadSymbol(lowerer, n) === symbol)
        found = true;
      return undefined;
    });
    if (found) return true;
  }
  return false;
}

/** The SC1090 a program class that extends a standard-library class with no
 * subclass layout reports. */
function builtinSubclassRefusal(name: string): string {
  return `extending the built-in class '${name}' (its instances have no subclass layout: keep the ${name} in a field of the class and forward the members you need; program classes can extend Error and its subclasses, EventEmitter, EventTarget, Event, Date, Array and the node:stream classes)`;
}

/** Standard-library values a class cannot extend: Node's heritage algorithm
 * links the subclass prototype to the base's, and these values have none.
 * Math, JSON, Reflect, Atomics and Intl are no constructors at all; Proxy is
 * callable and constructible, but has no `prototype` of its own. A JavaScript
 * definition that extends one throws a TypeError where it is written. */
const NON_CONSTRUCTOR_BUILTIN_BASES: ReadonlySet<string> = new Set([
  "Math",
  "JSON",
  "Reflect",
  "Atomics",
  "Intl",
  "Proxy",
]);

/** Whether `expr` names a standard-library value a class cannot extend
 * (NON_CONSTRUCTOR_BUILTIN_BASES): Node's definition throws a TypeError where
 * the class is written, so nothing may defer it. */
export function namesNonConstructorBuiltinBase(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (!ts.isIdentifier(expr)) return false;
  if (!NON_CONSTRUCTOR_BUILTIN_BASES.has(expr.text)) return false;
  return lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(expr) ?? undefined);
}

/** Whether a class whose base is a standard-library class with no subclass
 * layout still has a definition native code can build: its whole body is its
 * constructor, and the construction (the one part the layout is missing for)
 * throws the refusal where it happens.
 *
 * Node's definition reads the base and links the prototype without running any
 * constructor, so a module that only stores, re-exports or feature-detects such
 * a class keeps loading (a bundle's optional stream adapter, #5450). Members
 * that need the subclass layout (methods, fields, statics, blocks, decorators,
 * computed names, type arguments, a decorated constructor) keep the
 * definition-level refusal. */
function fencesConstructionOnly(decl: ts.ClassLikeDeclaration): boolean {
  // A JavaScript module's refusals defer to the operation that runs; a
  // TypeScript source's are build errors, and its subclass stays one.
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return false;
  if (decoratorNodesOf(decl).length > 0) return false;
  for (const member of decl.members.nodes) {
    if (!ts.isConstructorDeclaration(member)) return false;
    if (decoratorNodesOf(member).length > 0) return false;
  }
  return true;
}

/** The standard-library class a class whose construction is fenced
 * (fencesConstructionOnly) extends, lowered as the checked-dynamic class
 * value a JavaScript source reads it as. Node links the subclass to it
 * without constructing anything: `Object.getPrototypeOf(C)` IS the base
 * class and `Object.getPrototypeOf(C.prototype)` IS its prototype, so both
 * answers come from this value. Null when the heritage expression has no
 * checked-dynamic form, which leaves those links at Function.prototype and
 * Object.prototype. */
export function fencedBuiltinBaseValue(info: ClassInfo): IrExpr | null {
  const value = info.fencedBaseValue;
  return value !== undefined && value.type.kind === "dyn" ? value : null;
}

/** The `prototype` of the base a fenced construction extends
 * (fencedBuiltinBaseValue): the object Node's subclass prototype inherits
 * from. */
export function fencedBuiltinBasePrototype(info: ClassInfo, loc: SrcLoc): IrExpr | null {
  const base = fencedBuiltinBaseValue(info);
  if (base === null) return null;
  return {
    kind: "dynKeyGet",
    value: base,
    key: { kind: "strLit", value: "prototype", type: STRING, loc },
    type: DYN,
    loc,
  };
}

/** `class {…}` in expression position: a class definition bound to no
 * statement — once the static side is a value, the expression IS the
 * definition plus a classRef over it. A DECORATED class expression
 * whose decoration provably throws (the ambient-decorator shape) never
 * mints a class at all: evaluating the expression IS the
 * ReferenceError, so it lowers to exactly that read — every evaluation
 * throws identically, which is why the once-evaluated restriction and
 * the member fences don't apply.
 *
 * `binding` is the local of a function-local class declaration's name,
 * declared without a value; the class value assigns it before the class's
 * static members are defined (see initializeRuntimeStatics). */
export function lowerClassExpression(
  lowerer: Lowerer,
  expr: ts.ClassLikeDeclaration,
  binding?: IrLocal,
): IrExpr {
  if (
    decoratorNodesOf(expr).length > 0 ||
    expr.members.nodes.some((m) => decoratorNodesOf(m).length > 0)
  ) {
    if (!isJsSourceFile(ts.getSourceFileOfNode(expr)) && expr.typeParameters === undefined) {
      const thrown = guaranteedDecorationThrow(lowerer, expr);
      if (thrown) {
        // The expression's static type never materializes — the read
        // throws — so the nominal IR type only has to satisfy the
        // consumer. F64 is the ambient-undefRead convention.
        return nsUndefRead(lowerer, thrown.name, expr, F64);
      }
    }
  }
  const info = lowerClassExpressionInfo(lowerer, expr);
  // A function-local class expression's own name is a binding of its body:
  // declared before the members lower, so their references to the name
  // resolve to it. The class value captures it before it is assigned, as
  // it captures a class declaration's binding.
  if (
    !binding &&
    info.localClass &&
    ts.isClassExpression(expr) &&
    expr.name &&
    classExpressionNamesItself(lowerer, expr)
  ) {
    const own = lowerer.declareLocal(
      expr.name,
      expr.name.text,
      { kind: "classval", className: info.def.name },
      true,
    );
    const value = lowerClassValue(lowerer, expr, info, own);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: own.id, init: null, loc: value.loc }],
      result: value,
      type: value.type,
      loc: value.loc,
    };
  }
  return lowerClassValue(lowerer, expr, info, binding);
}

function lowerClassValue(
  lowerer: Lowerer,
  expr: ts.ClassLikeDeclaration,
  info: ClassInfo,
  binding: IrLocal | undefined,
): IrExpr {
  if (
    !info.localClass &&
    !info.expressionInitializationEmitted &&
    (info.callableBase ||
      info.def.baseValueGlobal ||
      info.runtimeStatics ||
      info.staticFields.length > 0 ||
      (info.staticBlocks?.length ?? 0) > 0)
  ) {
    info.expressionInitializationEmitted = true;
    lowerer.pendingClassExprInits.push(...lowerer.lowerStaticFieldInits(info));
  }
  if (info.localClass && !info.localClass.ready) {
    const context = newFnCtx(true, null, null, VOID);
    info.localClass.context = context;
    lowerer.fnStack.push(context);
    const diagsBefore = lowerer.diags.length;
    try {
      const bodies = lowerClassMembers(lowerer, info);
      for (const body of bodies) info.localClass.bodies.set(body.name, body);
      info.def.localCaptures = context.captures!;
      info.localClass.captureSources = context.captureSources;
      if (info.localClass.baseExpression && info.base) {
        info.def.localBaseCapture = info.def.localCaptures.length;
        info.def.localCaptures.push({
          localId: "%base",
          name: "base",
          type: { kind: "classval", className: info.base.def.name },
        });
      }
      info.localClass.ready = true;
      // A retry of the enclosing statement reuses these bodies.
      for (const d of lowerer.diags.slice(diagsBefore)) lowerer.loweredOnceDiags.add(d);
      lowerer.onExprClassCollected?.(info);
    } finally {
      lowerer.fnStack.pop();
      info.localClass.context = null;
    }
  }
  const value = classValueRef(lowerer, info, expr);
  if (info.localClass && info.callableBase && value.kind === "classRef") {
    const loc = locOf(expr);
    const base = lowerer.lowerExprExpecting(info.callableBase.expression, DYN);
    const baseLocal = lowerer.declareHiddenLocal("%classBase", DYN);
    const clsLocal = lowerer.declareHiddenLocal("%classValue", value.type);
    const baseRef: IrExpr = { kind: "varRef", localId: baseLocal.id, type: DYN, loc };
    const clsRef: IrExpr = { kind: "varRef", localId: clsLocal.id, type: value.type, loc };
    const boxed: IrExpr = { kind: "dynFrom", value: clsRef, type: DYN, loc };
    info.localPrototypeData = true;
    const built: IrExpr = {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: baseLocal.id, init: base, loc },
        {
          kind: "varDecl",
          localId: clsLocal.id,
          init: { ...value, captures: info.localClass.captureSources },
          loc,
        },
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "dyn.classInherit", args: [boxed, baseRef], type: DYN, loc },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.classPrototype",
            args: [
              boxed,
              info.callableBase.iterator
                ? iteratorPrototypeExpr(loc)
                : {
                    kind: "libCall",
                    fn: "dyn.classBasePrototype",
                    args: [baseRef],
                    type: DYN,
                    loc,
                  },
            ],
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      result: clsRef,
      type: value.type,
      loc,
    };
    return initializeRuntimeStatics(lowerer, info, built, binding);
  }
  if (info.localClass?.baseExpression && info.base && value.kind === "classRef") {
    const loc = locOf(expr);
    const base = lowerer.lowerExprExpecting(info.localClass.baseExpression, {
      kind: "classval",
      className: info.base.def.name,
    });
    const baseLocal = lowerer.declareHiddenLocal("%classBase", base.type);
    baseLocal.boxed = true;
    const clsLocal = lowerer.declareHiddenLocal("%classValue", value.type);
    const baseRef: IrExpr = { kind: "varRef", localId: baseLocal.id, type: base.type, loc };
    const clsRef: IrExpr = { kind: "varRef", localId: clsLocal.id, type: value.type, loc };
    const basePrototype = classPrototypeData(lowerer, info.base, loc, baseRef)!;
    info.localPrototypeData = true;
    const built: IrExpr = {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: baseLocal.id, init: base, loc },
        {
          kind: "varDecl",
          localId: clsLocal.id,
          init: { ...value, captures: [...info.localClass.captureSources, baseLocal.id] },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.classInherit",
            args: [
              { kind: "dynFrom", value: clsRef, type: DYN, loc },
              { kind: "dynFrom", value: baseRef, type: DYN, loc },
            ],
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.classPrototype",
            args: [{ kind: "dynFrom", value: clsRef, type: DYN, loc }, basePrototype],
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      result: clsRef,
      type: value.type,
      loc,
    };
    return initializeRuntimeStatics(lowerer, info, built, binding);
  }
  if (!info.localClass) return value;
  const classValue = initializeRuntimeStatics(
    lowerer,
    info,
    value.kind === "classRef" ? { ...value, captures: info.localClass.captureSources } : value,
    binding,
  );
  // The base resolves statically here, but Node still evaluates the
  // heritage expression each time the class definition runs, first.
  const heritage = heritageWithEffects(expr);
  if (heritage === undefined) return classValue;
  return {
    kind: "seqExpr",
    stmts: [lowerer.lowerExprStatement(heritage)],
    result: classValue,
    type: classValue.type,
    loc: classValue.loc,
  };
}

/** The `extends` expression of `decl` when evaluating it can have effects
 * (a call, construction, assignment, update, delete, await or yield
 * outside nested functions). */
function heritageWithEffects(decl: ts.ClassLikeDeclaration): ts.Expression | undefined {
  const heritage = extendsElementOf(decl)?.expression;
  if (heritage === undefined) return undefined;
  const effects = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))
      return false;
    if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isDeleteExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isYieldExpression(node) ||
      (ts.isPrefixUnaryExpression(node) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isPostfixUnaryExpression(node) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
    )
      return true;
    return ts.forEachChild(node, (child) => effects(child) || undefined) ?? false;
  };
  return effects(heritage) ? heritage : undefined;
}

/** The EXACT class a receiver expression is statically known to BE (not
 * merely be typed by): the class name itself, or a `const` binding
 * whose initializer is a class expression / class name. Such receivers
 * can never hold a subclass at runtime, so static WRITES through them
 * hit the declaring class's storage exactly (the shadowing hazards of
 * general class values don't arise). Null for everything else. */
export function exactClassOfReceiver(lowerer: Lowerer, expr: ts.Expression): ClassInfo | null {
  if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken) {
    const member = nsMemberIdentOf(lowerer, expr);
    if (member) return exactClassOfReceiver(lowerer, member);
  }
  // A class-valued lexical this is introduced only for an exact static
  // receiver specialization; ordinary instance this remains an object.
  if (expr.kind === ts.SyntaxKind.ThisKeyword) {
    const receiver = lowerer.resolveThis();
    return receiver?.type.kind === "classval"
      ? (lowerer.classes.get(receiver.type.className) ?? null)
      : null;
  }
  if (!ts.isIdentifier(expr)) return null;
  const symbol = lowerer.resolveValueSymbol(expr);
  if (!symbol) return null;
  const direct = lowerer.classBySymbol.get(symbol);
  // A rebindable decorated name is NOT exactly its class — the binding
  // may hold a replacing decorator's result (a subclass value), where a
  // static write would create an own property in JS. The general
  // class-value write fence answers instead.
  if (direct) return direct.classDecorators?.valueGlobalId !== undefined ? null : direct;
  const decl = symbol.valueDeclaration;
  if (
    !decl ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined ||
    !ts.isVariableDeclarationList(decl.parent) ||
    (decl.parent.flags & ts.NodeFlags.Const) === 0
  ) {
    return null;
  }
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (ts.isClassExpression(init))
    return lowerer.exprClassInfoByName.get(lowerer.classNamer(init)) ?? null;
  if (ts.isIdentifier(init)) {
    const initSym = lowerer.resolveValueSymbol(init);
    const aliased = initSym ? (lowerer.classBySymbol.get(initSym) ?? null) : null;
    // `const X = C` over a rebindable decorated name: X holds the
    // decoration result — not exactly C (see the direct case above).
    return aliased?.classDecorators?.valueGlobalId !== undefined ? null : aliased;
  }
  return null;
}

/** The class a PROPERTY-ASSIGNMENT binding pins — the salsa/CJS
 * declaration forms of a class expression: `Common.I = class {…}`
 * (expando members of a plain object), `exports.I = class {…}` /
 * `module.exports.I = class {…}` (CJS member exports), and
 * `module.exports = class {…}` (the whole-export replacement, whose
 * export symbol requirer bindings alias to). The symbol arrives in two
 * shapes — an ALIAS resolving to the class expression's own symbol
 * (valueDeclaration IS the ts.ClassExpression), or the expando property
 * symbol whose declarations are the assignment BinaryExpressions — and
 * both pin the class exactly when ONE top-level assignment declares it:
 * a reassigned property is a dynamic binding (the runtime class is
 * whichever assignment ran last), so it answers null and the caller's
 * fence names it. Collection is on demand and idempotent
 * (lowerClassExpressionInfo), so resolution order between files and
 * passes never matters. */
export function propertyAssignedClassInfoOf(
  lowerer: Lowerer,
  symbol: ts.Symbol | null | undefined,
): ClassInfo | null {
  if (!symbol) return null;
  const resolved =
    symbol.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
  const registered = lowerer.classBySymbol.get(resolved);
  if (registered) return registered;
  const decls = resolved.declarations;
  // The class expression's OWN symbol (tsgo's answer through CJS export
  // aliases): the declaration is the expression itself. Its top-level
  // assignment statement must be the binding's ONLY producer. The
  // resolved symbol registers in classBySymbol so every downstream
  // path — static reads, the `.name` fold, instanceof — answers like a
  // declaration from then on.
  if (decls.length === 1 && decls[0] !== undefined && ts.isClassExpression(decls[0])) {
    const assign = enclosingTopLevelClassAssignment(decls[0]);
    if (!assign || countAssignmentsTo(assign) !== 1) return null;
    const info = lowerer.lowerClassExpressionInfo(decls[0]);
    lowerer.classBySymbol.set(resolved, info);
    return info;
  }
  // The expando property symbol: every top-level `X.N = …` assignment is
  // one of its declarations — exactly one, binding a class expression,
  // pins the class.
  const assigns = decls.filter(
    (d): d is ts.BinaryExpression =>
      ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken,
  );
  if (assigns.length !== 1 || assigns.length !== decls.length) return null;
  const a = assigns[0]!;
  if (!ts.isExpressionStatement(a.parent) || !ts.isSourceFile(a.parent.parent)) return null;
  let rhs: ts.Expression = a.right;
  while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
  if (!ts.isClassExpression(rhs)) return null;
  const info = lowerer.lowerClassExpressionInfo(rhs);
  lowerer.classBySymbol.set(resolved, info);
  return info;
}

/** The top-level `… = <this class expression>` assignment a class
 * expression is the (paren-unwrapped) RHS of, or null. */
function enclosingTopLevelClassAssignment(expr: ts.ClassExpression): ts.BinaryExpression | null {
  let value: ts.Expression = expr;
  while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
  const p = value.parent;
  if (
    !ts.isBinaryExpression(p) ||
    p.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    p.right !== value ||
    !ts.isExpressionStatement(p.parent) ||
    !ts.isSourceFile(p.parent.parent)
  ) {
    return null;
  }
  return p;
}

/** How many top-level statements of the file assign the same target as
 * `assign` (textual LHS match — `module.exports`, `exports.I`,
 * `Common.I`): a second assignment makes the binding dynamic, so
 * callers refuse to pin the first one's class. */
function countAssignmentsTo(assign: ts.BinaryExpression): number {
  const sf = ts.getSourceFileOfNode(assign);
  // `exports.I` and `module.exports.I` are the SAME binding in Node
  // (exports aliases module.exports until a table replaces it) — fold
  // the member spellings together before comparing.
  const canon = (lhs: ts.Expression): string => {
    const text = ts.getTextOfNode(lhs).replace(/\s+/g, "");
    return text.startsWith("module.exports.") ? text.slice("module.".length) : text;
  };
  const target = canon(assign.left);
  let n = 0;
  for (const stmt of sf.statements.nodes) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const e = stmt.expression;
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      canon(e.left) === target
    ) {
      n++;
    }
  }
  return n;
}

/** `C.m(args)` / `X.m(args)` — static method calls, on the class name
 * directly or through a class VALUE. Resolution walks the chain
 * (nearest declarer, the compile-time prototype chain); through a
 * VALUE the call devirtualizes exactly when no strict descendant
 * redeclares the member (values never leave the static class's
 * subtree). A func-typed static FIELD in call position reads the
 * global and calls through the value. Null when the receiver isn't a
 * class name/value or the member doesn't resolve (the fences name the
 * site downstream). */
export function lowerStaticMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken) return null;
  if (access.expression.kind === ts.SyntaxKind.ThisKeyword) {
    const receiver = lowerer.resolveThis();
    const info =
      receiver?.type.kind === "classval" ? lowerer.classes.get(receiver.type.className) : undefined;
    if (info) return staticCallOn(lowerer, call, access, info, false);
  }
  // Namespace exports are immutable bindings to the same declaration as
  // named imports. Resolve them before asking for a constructor-value ABI:
  // a generic family has statics but no single constructor signature.
  if (ts.isPropertyAccessExpression(access.expression) && !access.expression.questionDotToken) {
    const member = nsMemberIdentOf(lowerer, access.expression);
    const symbol = member ? lowerer.resolveValueSymbol(member) : null;
    const info = symbol ? lowerer.classBySymbol.get(symbol) : undefined;
    if (info && info.classDecorators?.valueGlobalId === undefined) {
      if (symbol) fenceEarlyNsMemberRef(lowerer, access.expression, symbol);
      return staticCallOn(lowerer, call, access, info, false);
    }
  }
  // `module.exports.describe()` in a module whose whole export IS a
  // class expression: the receiver is exactly that class (the kept
  // export assignment pins it) — the direct-name rules apply.
  if (!ts.isIdentifier(access.expression)) {
    if (
      !isModuleExportsAccess(access.expression) ||
      !isCjsJsFile(ts.getSourceFileOfNode(access), lowerer.program)
    ) {
      let receiverType = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
      if (receiverType?.kind !== "classval" && isJsSourceFile(ts.getSourceFileOfNode(call))) {
        const receiver = tryLowerExpression(lowerer, access.expression);
        if (receiver?.type.kind === "classval") receiverType = receiver.type;
      }
      if (receiverType?.kind !== "classval") return null;
      const info = lowerer.classes.get(receiverType.className);
      if (!info) return null;
      const result = staticCallOn(lowerer, call, access, info, true);
      if (!result) return null;
      // Evaluate and validate the receiver before evaluating arguments.
      // A typed checker projection cannot turn a replaced field into a call
      // to the class that originally occupied it.
      const receiver = lowerer.lowerExprExpecting(access.expression, receiverType);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc: locOf(access.expression) }],
        result,
        type: result.type,
        loc: locOf(call),
      };
    }
    const whole = cjsClassExprWholeExportOf(ts.getSourceFileOfNode(access));
    if (!whole) return null;
    return staticCallOn(
      lowerer,
      call,
      access,
      lowerer.lowerClassExpressionInfo(whole.classExpr),
      false,
    );
  }
  const symbol = lowerer.resolveValueSymbol(access.expression);
  const direct =
    (symbol ? lowerer.classBySymbol.get(symbol) : undefined) ??
    // A require binding over `module.exports = class {…}`: the alias
    // lands on the expression's own symbol — exact, like the name.
    propertyAssignedClassInfoOf(lowerer, symbol) ??
    undefined;
  let info = direct ?? null;
  // A rebindable decorated name is a class VALUE receiver: the call
  // devirtualizes under the value rules (shadow fences below).
  let throughValue = direct?.classDecorators?.valueGlobalId !== undefined;
  if (!info) {
    const recvT = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
    if (recvT?.kind !== "classval") return null;
    info = lowerer.classes.get(recvT.className) ?? null;
    throughValue = true;
  }
  if (!info) return null;
  return staticCallOn(lowerer, call, access, info, throughValue);
}

/** True when a class-VALUE receiver can only hold `info`'s own class
 * object at runtime: the receiver provably IS the class
 * (exactClassOfReceiver — the name, or a const bound to the class
 * expression / class name), or `info` is a LEAF class, so no strict
 * descendant exists to flow into the slot (the static-write path's
 * rule — a rebindable decorated name rides this arm, since replacement
 * decorators fence any class with subclasses before minting the
 * rebindable global). Exactly then a #private static access through
 * the value always carries the declaring class's brand — Node's
 * TypeError cannot arise. */
export function classValueIsExactlyOwn(
  lowerer: Lowerer,
  recv: ts.Expression,
  info: ClassInfo,
): boolean {
  return exactClassOfReceiver(lowerer, recv) === info || info.subclasses.length === 0;
}

function staticCallOn(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  info: ClassInfo,
  throughValue: boolean,
): IrExpr | null {
  const loc = locOf(call);
  checkRefusedStaticUse(lowerer, info, access.name.text, access.name);
  const runtimeStatic = directRuntimeStaticCall(lowerer, call, access, info, throughValue);
  if (runtimeStatic) return runtimeStatic;
  // Date's statics through a class declared `extends Date`
  // (`Moment.UTC(...)`), which inherits them.
  if (dateRootOf(info) && !staticDeclarerOf(info, access.name.text)) {
    const date = lowerDateStaticCall(lowerer, call, access.name.text);
    if (date) return date;
  }
  const staticMember = findStaticOn(lowerer, info, access.name.text);
  // A statically known member that the class value's table does not carry
  // (a class whose only runtime static is its `Symbol.hasInstance` hook)
  // calls its own function, as it would without the hook. Reflection on the
  // class or a subclass replaces any static entry, fields included, so the
  // call asks the table then.
  const reflective = classValueStaticReadsLiveTable(lowerer, info, staticMember?.declarer ?? null);
  if (
    (hasRuntimeStatics(info) &&
      !access.name.text.startsWith("#") &&
      (!staticMember?.field || reflective) &&
      (!staticMember || runtimeStaticDefines(lowerer, info, access.name.text) || reflective)) ||
    (reflective && !access.name.text.startsWith("#")) ||
    (info.callableBase && !staticMember && !findGenericStaticOn(lowerer, info, access.name.text))
  ) {
    const recv = lowerer.lowerExprExpecting(access.expression, DYN);
    if (!call.arguments.nodes.some(ts.isSpreadElement))
      return {
        kind: "dynInvoke",
        recv,
        method: access.name.text,
        calleeName: ts.getTextOfNode(access),
        args: call.arguments.nodes.map((argument) => lowerer.lowerExprExpecting(argument, DYN)),
        type: DYN,
        loc,
      };
    // A runtime-length spread on a class value: get the method from the
    // class object's table at its own position, build the flattened argument
    // pack, then Reflect.apply it with the class value as receiver — JS's
    // GetV-then-Call order and its receiver.
    const recvLocal = lowerer.declareHiddenLocal("%staticRecv", DYN);
    const calleeLocal = lowerer.declareHiddenLocal("%staticCallee", DYN);
    const packed = dynArgumentPack(lowerer, call.arguments.nodes, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: recvLocal.id, init: recv, loc },
        {
          kind: "varDecl",
          localId: calleeLocal.id,
          init: {
            kind: "dynKeyGet",
            value: varRef(recvLocal.id, DYN, loc),
            key: { kind: "strLit", value: access.name.text, type: STRING, loc },
            type: DYN,
            loc,
          },
          loc,
        },
        ...packed.stmts,
      ],
      result: {
        kind: "libCall",
        fn: "dyn.reflectApply",
        args: [varRef(calleeLocal.id, DYN, loc), varRef(recvLocal.id, DYN, loc), packed.pack()],
        type: DYN,
        loc,
      },
      type: DYN,
      loc,
    };
  }
  // #private statics: through-a-VALUE receiver the call devirtualizes
  // exactly when the value can only BE the declaring class
  // (classValueIsExactlyOwn — a slot that could hold a descendant at
  // runtime fences, since only the declaring class object carries the
  // brand in JS), and the direct spelling resolves only on the
  // declaring class itself — `D.#s` is Node's TypeError.
  if (
    access.name.text.startsWith("#") &&
    throughValue &&
    !classValueIsExactlyOwn(lowerer, access.expression, info)
  ) {
    lowerer.unsupported(
      "SC1090",
      call,
      `calling the private static '${access.name.text}' through a class value (JS brands the declaring class object alone — call it through the class's own name)`,
    );
  }
  const found = findStaticOn(lowerer, info, access.name.text);
  if (found && access.name.text.startsWith("#") && found.declarer !== info) {
    lowerer.unsupported(
      "SC1090",
      call,
      `calling the private static '${access.name.text}' through the subclass '${info.def.name.replace(/^%|^%m\d+\./, "")}' (JS brands the declaring class object alone — Node throws a TypeError here; spell the declaring class's name)`,
    );
  }
  // A static accessor in call position (`C.make()` where `make` is a
  // getter, the class's own or one that redeclares an inherited method):
  // the call is a call of what the member read answers, as for a
  // func-typed static field. The read is the ordinary static read, with
  // its rules for a class-value receiver and a receiver-dependent getter.
  if (!found && findStaticAccessorOn(info, access.name.text)) {
    return staticValueCall(lowerer, call, access, lowerer.lowerExpr(access), throughValue);
  }
  if (!found) {
    // GENERIC static methods: monomorphized like top-level generic
    // functions, called directly as `%C.static:m%n` — with the same
    // through-a-VALUE shadowing fence as plain statics.
    const gfound = findGenericStaticOn(lowerer, info, access.name.text);
    if (!gfound) return classConstructorCall(lowerer, call, access, info);
    if (throughValue && staticShadowBelow(info, access.name.text)) {
      lowerer.unsupported(
        "SC1090",
        call,
        `calling the static member '${access.name.text}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
      );
    }
    const instance = genericCallInstance(
      lowerer,
      call,
      staticMethodForReceiver(lowerer, access, gfound.info, info, throughValue),
    );
    const args = lowerer.completeArgs(call.arguments.nodes, instance.params, loc, call);
    return { kind: "call", callee: instance.name, args, type: instance.returnType, loc };
  }
  if (throughValue && staticShadowBelow(info, access.name.text)) {
    lowerer.unsupported(
      "SC1090",
      call,
      `calling the static member '${access.name.text}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
    );
  }
  const specialized = findGenericStaticOn(lowerer, info, access.name.text);
  if (specialized?.declarer === found.declarer && specialized.info.implicitParams) {
    const instance = implicitCallInstance(
      lowerer,
      call,
      staticMethodForReceiver(lowerer, access, specialized.info, info, throughValue),
    );
    const args = lowerer.completeArgs(call.arguments.nodes, instance.params, loc, call);
    return { kind: "call", callee: instance.name, args, type: instance.returnType, loc };
  }
  if (found.field !== undefined) {
    // A func-typed static field in call position: read the global,
    // call through the value (the ctor-assigned-callback pattern).
    return staticValueCall(
      lowerer,
      call,
      access,
      { kind: "varRef", localId: found.field.globalId, type: found.field.type, loc },
      false,
    );
  }
  if (found.method.member.body && usesStaticReceiver(found.method.member)) {
    const generic = (found.method.receiverInfo ??= {
      decl: found.method.member,
      baseName: access.name.text,
      qualifiedName: `%${found.declarer.def.name}.static:${access.name.text}`,
      typeParams: [],
      instances: new Map(),
      member: { cls: found.declarer, kind: "static" },
    });
    const instance = genericCallInstance(
      lowerer,
      call,
      staticMethodForReceiver(lowerer, access, generic, info, throughValue),
    );
    return {
      kind: "call",
      callee: instance.name,
      args: lowerer.completeArgs(call.arguments.nodes, instance.params, loc, call),
      type: instance.returnType,
      loc,
    };
  }
  const fnName = `%${found.declarer.def.name}.static:${access.name.text}`;
  lowerer.noteEdge(fnName);
  const args = lowerer.completeArgs(call.arguments.nodes, found.method.params, loc, call);
  return { kind: "call", callee: fnName, args, type: found.method.ret, loc };
}

/** `C.x(args)` where the static `x` holds a function (a func-typed field,
 * or an accessor whose getter answers one): the call goes through the
 * value `callee`, with the class as its `this`. JavaScript evaluates the
 * receiver once, before it reads the member, and calls the function on
 * that value. A getter is code: it can rebind the variable a class-value
 * receiver is read from (`holder.make()` where the getter assigns
 * `holder`), so with `receiverMayChange` the receiver is held before the
 * read; a class name and `this` cannot be rebound, and reading a field
 * runs nothing. Null when the value is not a function the call can name. */
function staticValueCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  callee: IrExpr,
  receiverMayChange: boolean,
): IrExpr | null {
  if (callee.type.kind !== "func") return null;
  const loc = locOf(call);
  const params = callee.type.params;
  const args = call.arguments.nodes.map((a, i) => lowerer.lowerExprExpecting(a, params[i]));
  for (let i = args.length; i < params.length; i++) {
    const absent = omittedArgFor(lowerer, params[i]!, loc);
    if (!absent) {
      lowerer.unsupported(
        "SC1090",
        call,
        "calls omitting a non-optional parameter of the callee's type",
      );
    }
    args.push(absent);
  }
  const receiver = lowerer.lowerExprExpecting(access.expression, DYN);
  const type = callee.type.ret;
  if (!receiverMayChange) return { kind: "callValue", callee, receiver, args, type, loc };
  const held = lowerer.declareHiddenLocal("%staticReceiver", DYN);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: held.id, init: receiver, loc }],
    result: { kind: "callValue", callee, receiver: varRef(held.id, DYN, loc), args, type, loc },
    type,
    loc,
  };
}

/** `C.call(thisArg, ...)` / `C.apply(thisArg, args)` on a program class that
 * declares no such static: Function.prototype.call/apply invoke the class
 * constructor without `new`, which throws Node's TypeError "Class
 * constructor C cannot be invoked without 'new'" after the arguments are
 * evaluated (and, for apply, after the argument list is read). The boxed
 * class value's call path throws exactly that. Neither expando statics nor
 * writes through untyped values can give a class an own `call` or `apply`.
 * A receiver that may hold a subclass at run time (a class value, `this` in
 * a static method) needs every subclass to lack such a static too. The
 * receiver must be one the caller does not evaluate again (a name, `this`,
 * or a namespace member). Null otherwise. */
function classConstructorCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  info: ClassInfo,
): IrExpr | null {
  const name = access.name.text;
  const receiver = access.expression;
  if (
    (name !== "call" && name !== "apply") ||
    !info.decl ||
    info.def.runtime ||
    info.builtinError ||
    info.builtinEmitter ||
    info.builtinStream ||
    info.builtinEventTarget ||
    info.runtimeStatics?.length ||
    declaresStaticAbove(info, name) ||
    (exactClassOfReceiver(lowerer, receiver) !== info &&
      info.subclasses.some((subclass) => declaresStaticBelow(subclass, name))) ||
    call.arguments.nodes.some(ts.isSpreadElement) ||
    !(
      ts.isIdentifier(receiver) ||
      receiver.kind === ts.SyntaxKind.ThisKeyword ||
      (ts.isPropertyAccessExpression(receiver) && nsMemberIdentOf(lowerer, receiver) !== null)
    )
  )
    return null;
  return {
    kind: "dynInvoke",
    recv: lowerer.lowerExprExpecting(receiver, DYN),
    method: name,
    calleeName: ts.getTextOfNode(access),
    args: call.arguments.nodes.map((argument) => lowerer.lowerExprExpecting(argument, DYN)),
    type: DYN,
    loc: locOf(call),
  };
}

/** Whether `info`'s declaration has a static member that may be named `name`
 * (a method, field or accessor of that name, or a computed name), or `info`
 * has no declaration to tell. */
function declaresStatic(info: ClassInfo, name: string): boolean {
  if (!info.decl) return true;
  return info.decl.members.nodes.some(
    (member) =>
      member.name !== undefined &&
      ts.canHaveModifiers(member) &&
      ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword) ===
        true &&
      (ts.isComputedPropertyName(member.name) ||
        ((ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
          member.name.text === name)),
  );
}

/** declaresStatic over `info` and its bases, which it inherits statics from. */
function declaresStaticAbove(info: ClassInfo, name: string): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) if (declaresStatic(c, name)) return true;
  return false;
}

/** declaresStatic over `info` and its subclasses, or runtime statics, which a
 * function-local JavaScript class defines at run time. */
function declaresStaticBelow(info: ClassInfo, name: string): boolean {
  return (
    declaresStatic(info, name) ||
    !!info.runtimeStatics?.length ||
    info.subclasses.some((subclass) => declaresStaticBelow(subclass, name))
  );
}

/** `C.m(...)` where `m` is a static method that a function-local
 * JavaScript class defines at runtime (a factory's `class extends base`),
 * inherited by `C` through its statically known base chain. When the body
 * captures nothing from the factory's scope, every evaluation of the class
 * defines the same method, so the call lowers directly with `this` bound
 * to `C`, as a free function given `C` would. A receiver-dependent result
 * (a class built from `this`) then keeps a static base. Null when another
 * declaration of `m` answers first, the program assigns that member, or
 * the method form has no direct lowering. */
function directRuntimeStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  info: ClassInfo,
  throughValue: boolean,
): IrExpr | null {
  const name = access.name.text;
  if (throughValue || name.startsWith("#")) return null;
  let declarer: ClassInfo | null = null;
  let member: ts.MethodDeclaration | null = null;
  let throughReflective = false;
  for (let c: ClassInfo | null = info; c; c = c.base) {
    // Any class between the receiver and the collected member can gain an
    // own property for the name by reflection (`Object.assign(D, ...)`).
    if (c.reflectiveStatics) throughReflective = true;
    if (hasOwnStatic(c, name)) return null;
    // A computed name defines the key it folds to, so `static ['m']` in
    // this class answers for `m` and hides the inherited method.
    const runtime = c.runtimeStatics?.find((element) => {
      const elementName = (element as { name?: ts.PropertyName }).name;
      return elementName !== undefined && classMemberNameOf(lowerer, elementName) === name;
    });
    if (runtime) {
      if (!ts.isMethodDeclaration(runtime) || !runtime.body) return null;
      declarer = c;
      member = runtime;
      break;
    }
  }
  if (!declarer || !member || !declarer.decl) return null;
  // Reflection can replace this table entry after the statement ran: the
  // call must read the class object's table, not the collected method.
  if (throughReflective) return null;
  if (member.asteriskToken || member.typeParameters?.nodes) return null;
  if (member.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword))
    return null;
  if (hasLexicalSuper(member) || capturesEnclosingScope(lowerer, member, declarer.decl))
    return null;
  if (memberAssigned(lowerer, member, name) || bodyReadsArguments(member)) return null;
  const implicit =
    member.parameters.nodes.length === 0 ? null : implicitAnyParamSymbolsOf(lowerer, member, true);
  if (member.parameters.nodes.length > 0 && !implicit) return null;
  let calls = declarer.runtimeStaticCalls;
  if (!calls) {
    calls = new Map();
    declarer.runtimeStaticCalls = calls;
  }
  const method: GenericFnInfo = calls.get(name) ?? {
    decl: member,
    baseName: name,
    qualifiedName: `%${declarer.def.name}.runtimeStatic:${name}`,
    typeParams: [],
    instances: new Map(),
    member: { cls: declarer, kind: "static" },
    ...(implicit ? { implicitParams: implicit } : {}),
  };
  calls.set(name, method);
  // A direct lowering the method form does not support keeps the dynamic
  // call: its refusal is not this program's error.
  const sink: ScrDiagnostic[] = [];
  const previousSink = lowerer.diagSink;
  lowerer.diagSink = sink;
  let lowered: IrExpr;
  try {
    const receiver = staticMethodForReceiver(lowerer, access, method, info, false);
    const instance = implicit
      ? implicitCallInstance(lowerer, call, receiver)
      : genericCallInstance(lowerer, call, receiver);
    lowered = {
      kind: "call",
      callee: instance.name,
      args: lowerer.completeArgs(call.arguments.nodes, instance.params, locOf(call), call),
      type: instance.returnType,
      loc: locOf(call),
    };
  } catch (error) {
    if (error instanceof PoisonError) return null;
    throw error;
  } finally {
    lowerer.diagSink = previousSink;
  }
  return sink.length === 0 ? lowered : null;
}

/** `super` inside the method (arrows included) names the defining
 * class's base, which a receiver specialization does not track. */
function hasLexicalSuper(root: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.SuperKeyword) found = true;
    if (
      (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    )
      return;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(root, visit);
  return found;
}

/** The method reads a binding declared in a function that encloses its
 * class: each evaluation of the class can see a different value. */
function capturesEnclosingScope(
  lowerer: Lowerer,
  member: ts.MethodDeclaration,
  classDecl: ts.ClassLikeDeclaration,
): boolean {
  let scope: ts.Node | undefined = classDecl.parent;
  while (scope && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  if (!scope || ts.isSourceFile(scope)) return false;
  const inside = (node: ts.Node, container: ts.Node): boolean => {
    for (let n: ts.Node | undefined = node; n; n = n.parent) if (n === container) return true;
    return false;
  };
  let captured = false;
  const visit = (node: ts.Node): void => {
    if (captured) return;
    if (ts.isIdentifier(node)) {
      const symbol = lowerer.checker.getSymbolAtLocation(node);
      const decl = symbol ? symbol.valueDeclaration : undefined;
      // The enclosing function's own name is the same binding for every
      // evaluation.
      if (decl && decl !== scope && inside(decl, scope) && !inside(decl, member)) captured = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(member, visit);
  return captured;
}

/** Some code assigns or deletes a member of this name, or defines it by
 * reflection: the member a runtime lookup finds can then differ. */
function memberAssigned(lowerer: Lowerer, member: ts.MethodDeclaration, name: string): boolean {
  let found = false;
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (found) continue;
    if (!ts.sourceTextIncludes(sf, name)) continue;
    ts.walkPreorder(sf, (node) => {
      if (found) return "skip";
      if (ts.isPropertyAccessExpression(node) && node.name.text === name) {
        const parent = node.parent;
        if (
          parent &&
          ((ts.isBinaryExpression(parent) &&
            parent.left === node &&
            parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
            ts.isDeleteExpression(parent))
        )
          found = true;
      }
      if (ts.isStringLiteral(node) && node.text === name && node !== member.name) {
        const parent = node.parent;
        if (parent && (ts.isCallExpression(parent) || ts.isElementAccessExpression(parent)))
          found = true;
      }
      return undefined;
    });
  }
  return found;
}

function staticMethodForReceiver(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  method: GenericFnInfo,
  receiver: ClassInfo,
  throughValue: boolean,
): GenericFnInfo {
  if (!usesStaticReceiver(method.decl)) return method;
  if (throughValue && !classValueIsExactlyOwn(lowerer, access.expression, receiver)) {
    lowerer.unsupported(
      "SC1090",
      access,
      "receiver-dependent static methods through a polymorphic class value",
    );
  }
  return staticMethodOnReceiver(lowerer, access, method, receiver);
}

/** The specialization of a static method whose body reads `this` for a
 * receiver the caller has proven to be exactly `receiver`: `this` is that
 * class in the specialized body. */
function staticMethodOnReceiver(
  lowerer: Lowerer,
  blame: ts.Node,
  method: GenericFnInfo,
  receiver: ClassInfo,
): GenericFnInfo {
  // A private name in the inherited body belongs to the declaring class,
  // even when the receiver declares a different private with that spelling.
  // Do not resolve it by receiver name until the static ABI tracks the brand.
  if (method.member && method.member.cls !== receiver && hasLexicalPrivateReference(method.decl)) {
    lowerer.unsupported(
      "SC1090",
      blame,
      "private member references in an inherited receiver-dependent static method",
    );
  }
  const instances = (method.receiverSpecializations ??= new Map());
  let specialized = instances.get(receiver.def.name);
  if (!specialized) {
    specialized = {
      ...method,
      qualifiedName: `${method.qualifiedName}%on.${receiver.def.name}`,
      instances: new Map(),
      staticReceiver: receiver,
      receiverSpecializations: new Map(),
    };
    instances.set(receiver.def.name, specialized);
  }
  return specialized;
}

/** The module function the static method `name` runs as for a receiver
 * that is exactly `receiver`, with no call expression at hand: the nearest
 * declaration at or above the receiver, specialized for it when the body
 * reads `this` or `super`. `from` is where the lookup starts: the receiver,
 * or the base of the class a `super` member is read in. Null when no plain
 * static method of that name resolves (a field, a generic method, a class
 * that keeps its statics in a run-time table). */
export function staticMethodFunctionFor(
  lowerer: Lowerer,
  blame: ts.Node,
  receiver: ClassInfo,
  name: string,
  from: ClassInfo = receiver,
): { fn: string; params: ParamShape[]; ret: IrType; receiverDependent: boolean } | null {
  if (hasRuntimeStatics(receiver) || receiver.callableBase) return null;
  const found = findStaticOn(lowerer, from, name);
  if (!found || found.method === undefined || !found.method.member.body) return null;
  if (findGenericStaticOn(lowerer, from, name)) return null;
  if (!usesStaticReceiver(found.method.member)) {
    return {
      fn: `%${found.declarer.def.name}.static:${name}`,
      params: found.method.params,
      ret: found.method.ret,
      receiverDependent: false,
    };
  }
  const generic = (found.method.receiverInfo ??= {
    decl: found.method.member,
    baseName: name,
    qualifiedName: `%${found.declarer.def.name}.static:${name}`,
    typeParams: [],
    instances: new Map(),
    member: { cls: found.declarer, kind: "static" },
  });
  const instance = staticReceiverInstance(
    lowerer,
    blame,
    staticMethodOnReceiver(lowerer, blame, generic, receiver),
    found.method.params,
    found.method.ret,
  );
  return {
    fn: instance.name,
    params: instance.params,
    ret: instance.returnType,
    receiverDependent: true,
  };
}

/** Static member access through a class VALUE (`X.m` where X is
 * classval-typed): devirtualized — the member resolves against the
 * static class's chain, exact when no strict descendant redeclares it
 * (values in the slot never leave the subtree). `X.name` is the one
 * genuinely dynamic member: the class.name libCall reads the runtime
 * class object's stored name. Null when the receiver isn't a class
 * value or the member doesn't resolve. */
export function lowerClassValueProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  // A cast that erases the class value's type (`(ctor as any).x`) erases at
  // run time too: the receiver is still the class object `ctor` holds, so
  // the read looks through the cast to find the class whose table answers.
  const recvNode = erasedCastOperand(lowerer, expr.expression);
  const recvT = storedClassValueType(lowerer, recvNode);
  if (recvT?.kind !== "classval") return null;
  const loc = locOf(expr);
  const member = expr.name.text;
  // A private name is never a property key: it reads the declaring class's
  // own storage after the brand rules below, never a public property of
  // the same spelling that the class object's table may hold.
  const privateName = ts.isPrivateIdentifier(expr.name);
  const info = lowerer.classes.get(recvT.className);
  // A runtime-provided class value answers `.name` from its class object;
  // its other statics (`Error.stackTraceLimit`) keep their own lowerings.
  if (info?.def.runtime && member !== "name") return null;
  const storedMember = info ? findStaticOn(lowerer, info, member) : undefined;
  // A statically known member that the class value's table does not carry
  // (a class whose only runtime static is its `Symbol.hasInstance` hook)
  // reads its own storage, as it would without the hook. Reflection on a
  // class the value may hold replaces any static entry, fields included: the
  // table is the live answer then, for this class value and for a subclass of
  // it that the slot's type admits.
  const reflective = info
    ? classValueStaticReadsLiveTable(lowerer, info, storedMember?.declarer ?? null)
    : false;
  if (
    info &&
    !privateName &&
    ((hasRuntimeStatics(info) &&
      (!storedMember?.field || reflective) &&
      (!storedMember || runtimeStaticDefines(lowerer, info, member) || reflective)) ||
      reflective ||
      (info.callableBase && !storedMember))
  )
    return {
      kind: "dynKeyGet",
      value: lowerer.lowerExprExpecting(expr.expression, DYN),
      key: { kind: "strLit", value: member, type: STRING, loc },
      type: DYN,
      loc,
    };
  // A cast erased the class value's type (`(C as any).x`): the read asks
  // the object, as JavaScript's [[Get]] does, and the class's static table
  // answers own and inherited names alike. Only a subtree whose class
  // values all carry a complete table qualifies — everywhere else the
  // checks below keep their diagnostics rather than answer `undefined` for
  // a member the table does not hold.
  const anyTyped =
    (lowerer.typeOf(expr.expression).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  const staticClassName = ts.isIdentifier(recvNode) || recvNode.kind === ts.SyntaxKind.ThisKeyword;
  if (
    info &&
    anyTyped &&
    storedMember?.field !== undefined &&
    (staticOwnUpdatesBelow(lowerer, info, member) ||
      (!staticClassName &&
        staticOwnOwners(lowerer, info, storedMember.declarer, member).length > 0))
  ) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `reading the static member '${member}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' updates it through a class name, so the runtime class decides which counter answers)`,
    );
  }
  if (
    info &&
    !privateName &&
    anyTyped &&
    storedMember?.field !== undefined &&
    !staticShadowBelow(info, member) &&
    staticClassName
  )
    return lowerer.coerceToExpected(
      staticFieldReadValue(
        lowerer,
        info,
        member,
        { declarer: storedMember.declarer, field: storedMember.field },
        loc,
      ),
      DYN,
    );
  if (info && !privateName && anyTyped && classStaticsSubtreeReadable(lowerer, info))
    return {
      kind: "dynKeyGet",
      value: lowerer.lowerExprExpecting(expr.expression, DYN),
      key: { kind: "strLit", value: member, type: STRING, loc },
      type: DYN,
      loc,
    };
  // `X.name` reads the RUNTIME class object's stored name — the one
  // genuinely dynamic member. It CONSUMES the receiver (no evaluation
  // is discarded), so any receiver expression is fine here.
  if (member === "name") {
    const recv = lowerer.lowerExpr(recvNode);
    if (recv.type.kind !== "classval") return null;
    return { kind: "libCall", fn: "class.name", args: [recv], type: STRING, loc };
  }
  if (!info) return null;
  if (
    !ts.isIdentifier(recvNode) &&
    recvNode.kind !== ts.SyntaxKind.ThisKeyword &&
    // `module.exports.label` in a class-replaced CJS module: the
    // receiver is the exact exported class, and the read is
    // side-effect-free — as bindable as an identifier.
    !(
      isModuleExportsAccess(expr.expression) &&
      isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)
    )
  ) {
    // Devirtualized reads DISCARD the receiver value, so only
    // side-effect-free receivers are claimed (the instanceOf fold
    // rule); computed ones meet the pointed fence with a bindable fix.
    lowerer.unsupported(
      "SC1090",
      expr,
      "static member access through a computed class-value expression (bind the class value to a variable first)",
    );
  }
  // A static accessor through a class value: the getter the static class
  // resolves, exact when no subclass redeclares the property and the
  // getter does not read `this` (or the value can only be this class).
  if (findStaticAccessorOn(info, member)) {
    if (staticShadowBelow(info, member)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `reading the static member '${member}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
      );
    }
    const getter = findStaticOn(lowerer, info, `get:${member}`);
    if (
      getter?.method &&
      usesStaticReceiver(getter.method.member) &&
      !classValueIsExactlyOwn(lowerer, expr.expression, info)
    ) {
      lowerer.unsupported(
        "SC1090",
        expr,
        "receiver-dependent static accessors through a polymorphic class value",
      );
    }
    const read = staticAccessorRead(lowerer, info, member, expr, loc);
    if (read) return read;
  }
  // The direct class-name spelling resolved in lowerStaticFieldRead;
  // reaching here means the receiver is a classval-typed BINDING.
  const found = findStaticOn(lowerer, info, member);
  if (!found) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `the static member '${member}' of class '${info.def.name.replace(/^%|^%m\d+\./, "")}' (static accessors and initializer-less static fields have no lowering, and Function members like .call/.bind/.prototype have no value form)`,
    );
  }
  // #private statics read through a class VALUE exactly when the value
  // can only BE the declaring class (classValueIsExactlyOwn — a const
  // bound to the class expression / class name, or a leaf class): a
  // slot that could hold a descendant at runtime fences, since JS
  // brands the declaring class object alone (Node's TypeError on any
  // other receiver). The direct class-name spelling resolved in
  // lowerStaticFieldRead, so a private reaching here is a
  // classval-typed binding.
  if (privateName) {
    // The checker resolves the name against the receiver's type, which a
    // cast erases (`(ctor as any).#x`): JavaScript resolves it lexically,
    // so the class whose body declares it must be the receiver's class.
    if (privateNameDeclaration(expr.name)?.cls !== info.decl) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `reading the private name '${member}' through a class value whose class did not declare it (JS resolves a private name in the enclosing class body — spell the declaring class's name)`,
      );
    }
    if (!classValueIsExactlyOwn(lowerer, recvNode, info)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `reading the private static '${member}' through a class value (JS brands the declaring class object alone — spell the declaring class's name)`,
      );
    }
    if (found.declarer !== info) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `reading the private static '${member}' through the subclass '${info.def.name.replace(/^%|^%m\d+\./, "")}' (JS brands the declaring class object alone — Node throws a TypeError here; spell the declaring class's name)`,
      );
    }
  }
  if (staticShadowBelow(info, member)) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `reading the static member '${member}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it, so the runtime class decides which declaration answers)`,
    );
  }
  if (found.field !== undefined) {
    if (staticOwnUpdatesBelow(lowerer, info, member)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `reading the static member '${member}' through a class value (a subclass of '${info.def.name.replace(/^%|^%m\d+\./, "")}' updates it through a class name, so the runtime class decides which counter answers)`,
      );
    }
    const value = staticFieldReadValue(
      lowerer,
      info,
      member,
      { declarer: found.declarer, field: found.field },
      loc,
    );
    return found.field.runtimeOptional ? value : lowerer.maybeNarrow(value, expr);
  }
  return staticMethodValue(lowerer, found.declarer, member, found.method, expr, loc);
}

/** An abstract method's signature — lambdaSignature minus the body check
 * (an abstract declaration IS exactly a signature; tsc rejects the
 * async/generator/generic-with-body combinations before this runs, and
 * the generic case fences at the caller). */
function abstractMemberSignature(
  lowerer: Lowerer,
  member: ts.MethodDeclaration,
): { shapes: ParamShape[]; ret: IrType } {
  for (const param of member.parameters.nodes) {
    if (!ts.isIdentifier(param.name)) lowerer.unsupported("SC1031", param);
  }
  return {
    shapes: lowerer.paramShapes(member.parameters.nodes),
    ret: lowerer.declaredReturnType(member, member.name),
  };
}

/** A nominal return subtype uses the same owned pointer as the inherited
 * return slot. The current class is still being collected, so consult its
 * already collected base chain before the complete class graph is available. */
/** An inherited ASYNC method that an override now dispatches against: its
 * slot becomes a plain function returning the body's promise, and the
 * async body lowers behind it as `%C.m$own` (the adapter path with an
 * identity conversion), so a virtual call never enters an async body
 * without its spawn wrapper. */
function thunkAsyncSlot(
  overridden: { declarer: ClassInfo; sig: ClassMethodSignature },
  mName: string,
): void {
  if (overridden.sig.async !== true) return;
  const declarer = overridden.declarer;
  // The slot answers the body's promise: an untyped async method's `dyn`
  // result is the promise's payload, so the slot's ABI is that promise. An
  // async generator method's slot keeps its generator object.
  const ret: IrType =
    overridden.sig.gen || overridden.sig.ret.kind === "promise"
      ? overridden.sig.ret
      : { kind: "promise", inner: overridden.sig.ret };
  declarer.returnAdapters ??= new Map();
  if (!declarer.returnAdapters.has(mName)) {
    declarer.returnAdapters.set(mName, {
      params: [...overridden.sig.params],
      ret,
      async: true,
    });
  }
  overridden.sig.ret = ret;
  delete overridden.sig.async;
}

function overrideReturnAbi(
  lowerer: Lowerer,
  declared: IrType,
  inherited: IrType,
  className: string,
  base: ClassInfo | null,
): IrType {
  // A return narrowed to part of an inherited union (`Meta` for
  // `Meta | undefined`) keeps the union ABI; returns convert into it.
  if (inherited.kind === "union" && !typeEquals(declared, inherited)) {
    const arms = lowerer.unions.get(inherited.unionId)?.arms ?? [];
    const fits = (type: IrType): boolean =>
      arms.some(
        (arm) =>
          typeEquals(arm, type) ||
          (arm.kind === "object" &&
            type.kind === "object" &&
            lowerer.isSubclassOf(type.className, arm.className)),
      );
    const parts =
      declared.kind === "union" ? (lowerer.unions.get(declared.unionId)?.arms ?? []) : [declared];
    return parts.length > 0 && parts.every(fits) ? inherited : declared;
  }
  if (declared.kind !== "object" || inherited.kind !== "object") return declared;
  if (
    lowerer.isSubclassOf(declared.className, inherited.className) ||
    (declared.className === className &&
      base !== null &&
      (base.def.name === inherited.className ||
        lowerer.isSubclassOf(base.def.name, inherited.className)))
  )
    return inherited;
  return declared;
}

/** The nearest declaration of `name` at or above `info` — the method a
 * receiver of that static class runs when nothing below overrides it. */
export function findMethodOn(
  lowerer: Lowerer,
  info: ClassInfo | null,
  name: string,
): {
  declarer: ClassInfo;
  sig: {
    params: ParamShape[];
    ret: IrType;
    abstract?: true;
    async?: true;
    gen?: NonNullable<IrFunction["generator"]>;
  };
} | null {
  for (let c = info; c; c = c.base) {
    const sig = c.methods.get(name);
    if (sig) return { declarer: c, sig };
  }
  return null;
}

/** The nearest declaration of `name` at or above `info` that has a body.
 * An abstract declaration emits no prototype member, so JavaScript's
 * prototype chain walks past it to the implementation above; null when no
 * class in the chain implements the method. */
export function findImplementationOn(
  lowerer: Lowerer,
  info: ClassInfo | null,
  name: string,
): ReturnType<typeof findMethodOn> {
  for (
    let found = findMethodOn(lowerer, info, name);
    found;
    found = findMethodOn(lowerer, found.declarer.base, name)
  ) {
    if (found.sig.abstract !== true) return found;
  }
  return null;
}

/** The Object.prototype methods every class instance inherits. */
const OBJECT_PROTOTYPE_METHODS: ReadonlySet<string> = new Set([
  "toString",
  "toLocaleString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

/** True when a built-in supplies `name` above `declarer`'s abstract
 * re-declaration: Object.prototype for every class, or a member of the
 * built-in class the chain extends (Array, Date, EventEmitter, ...). When
 * no program class implements the method (findImplementationOn is null),
 * the prototype chain still reaches that built-in's function, so a call
 * does not throw. */
export function builtinSuppliesMethod(
  lowerer: Lowerer,
  declarer: ClassInfo,
  name: string,
): boolean {
  if (OBJECT_PROTOTYPE_METHODS.has(name)) return true;
  const seen = new Set<ts.Node>();
  for (let cls: ts.Node | undefined = declarer.decl ?? undefined; cls && !seen.has(cls);) {
    seen.add(cls);
    if (!ts.isClassLikeDeclaration(cls)) return false;
    const base = cls.heritageClauses?.nodes.find(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
    )?.types.nodes[0];
    if (!base) return false;
    // The nearest declaration of `name` above `cls`: a built-in's, or a
    // program class's abstract re-declaration, whose own base is next.
    const prop = lowerer.checker.getPropertyOfType(lowerer.checker.getTypeAtLocation(base), name);
    if (!prop) return false;
    if (lowerer.isStdlibSymbol(prop)) return true;
    cls = prop.declarations.find((d) => d.parent && ts.isClassLikeDeclaration(d.parent))?.parent;
  }
  return false;
}

/** True when `sub` is a STRICT descendant of `sup` in the class graph. */
export function isSubclassOf(lowerer: Lowerer, sub: string, sup: string): boolean {
  if (sub === sup) return false;
  for (let c = lowerer.classes.get(sub); c; c = c.base ?? undefined) {
    if (c.def.name === sup && c.def.name !== sub) return true;
    for (let family = c.genericInstance?.family; family; family = family.base ?? undefined) {
      if (family.def.name === sup) return true;
    }
  }
  return false;
}

/** In an extends-hierarchy (as base or derived): the class carries a
 * vtable and participates in dynamic instanceof; standalone classes keep
 * their exact pre-inheritance layout and behavior. */
export function inHierarchy(lowerer: Lowerer, info: ClassInfo): boolean {
  // The runtime emitter class is ALWAYS a hierarchy member: ScrEmitter
  // carries its vtable word whether or not the program subclasses it
  // (the runtime allocates bare instances with scr_emitter_vt).
  return info.base !== null || info.subclasses.length > 0 || info.builtinEmitter === true;
}

/** True when some STRICT descendant of `info` declares `name` with a BODY
 * — the whole-program devirtualization test: a call through this static
 * class can reach a distinct implementation, so it must dispatch
 * dynamically. Abstract re-declarations don't count (they carry no
 * implementation; the concrete ones below them do, via the recursion). */
export function overrideBelow(lowerer: Lowerer, info: ClassInfo, name: string): boolean {
  if (info.decl !== null && localOverrideBelow(lowerer, info.decl, name)) return true;
  return info.subclasses.some((s) => {
    const m = s.methods.get(name);
    return (m !== undefined && m.abstract !== true) || lowerer.overrideBelow(s, name);
  });
}

/** The class node an `extends` clause names: a class declaration, or the
 * class expression a variable is initialized with. */
function extendedClassNode(lowerer: Lowerer, decl: ts.ClassLikeDeclaration): ts.Node | null {
  const heritage = decl.heritageClauses?.nodes.find(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  )?.types?.nodes[0]?.expression;
  if (!heritage || !ts.isIdentifier(heritage)) return null;
  let symbol = lowerer.checker.getSymbolAtLocation(heritage);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  const target = symbol?.valueDeclaration;
  if (!target) return null;
  if (ts.isClassDeclaration(target) || ts.isClassExpression(target)) return target;
  if (ts.isVariableDeclaration(target) && target.initializer) {
    let init: ts.Expression = target.initializer;
    while (ts.isParenthesizedExpression(init)) init = init.expression;
    if (ts.isClassExpression(init)) return init;
  }
  return null;
}

/** The function-local classes that extend the class node `base`. Function
 * bodies lower on demand, after code that may already call methods of a
 * class their local classes extend, so such a subclass is not yet in its
 * base's `subclasses` when those calls lower. */
function localSubclassesOf(lowerer: Lowerer, base: ts.Node): readonly ts.ClassLikeDeclaration[] {
  let index = lowerer.localSubclassIndex;
  if (index === null) {
    index = new Map();
    const files = lowerer.moduleOrder.length > 0 ? lowerer.moduleOrder : [lowerer.entry];
    for (const sf of files) {
      if (!ts.sourceTextIncludes(sf, "extends")) continue;
      ts.walkPreorder(sf, (node) => {
        if (
          (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
          node.heritageClauses !== undefined &&
          perEvaluationClass(node)
        ) {
          const extended = extendedClassNode(lowerer, node);
          if (extended) {
            const list = index!.get(extended);
            if (list) list.push(node);
            else index!.set(extended, [node]);
          }
        }
        return undefined;
      });
    }
    lowerer.localSubclassIndex = index;
  }
  return index.get(base) ?? [];
}

/** True when a function-local class below the class node `base` declares
 * a concrete instance method or accessor `name` (accessors are keyed
 * `get:x` and `set:x`). A call on `base`'s class then dispatches on the
 * receiver; devirtualization turns it back into a direct call when no such
 * override is reachable. */
export function localOverrideBelow(
  lowerer: Lowerer,
  base: ts.Node,
  name: string,
  visited?: Set<ts.Node>,
): boolean {
  const subclasses = localSubclassesOf(lowerer, base);
  if (subclasses.length === 0) return false;
  visited ??= new Set();
  if (visited.has(base)) return false;
  visited.add(base);
  const accessor = name.startsWith("get:") ? "get" : name.startsWith("set:") ? "set" : null;
  const member = accessor ? name.slice(4) : name;
  return subclasses.some(
    (sub) =>
      sub.members.nodes.some(
        (m) =>
          (accessor === null
            ? ts.isMethodDeclaration(m)
            : accessor === "get"
              ? ts.isGetAccessorDeclaration(m)
              : ts.isSetAccessorDeclaration(m)) &&
          m.body !== undefined &&
          m.name !== undefined &&
          (name === INSPECT_CUSTOM_MEMBER
            ? ts.isComputedPropertyName(m.name) && isInspectCustomAccess(lowerer, m.name.expression)
            : (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && m.name.text === member) &&
          !ts.getModifiers(m)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword),
      ) || localOverrideBelow(lowerer, sub, name, visited),
  );
}

/** Whether a class member named `name` redeclares, as another kind of
 * member, something a class of the program above it declares with a body:
 * an accessor (`accessor` true) or a method. An abstract declaration is
 * erased, and whatever implements it is the only member. The checker
 * rejects a method or a field over an inherited accessor and an accessor
 * over an inherited method (TS2423, TS2611), but a suppressed error still
 * compiles, and the members of the base class would keep reaching the
 * inherited declaration where Node finds the redeclaration. A runtime
 * class's members are not declarations of the program. */
function redeclaresInheritedMember(
  lowerer: Lowerer,
  base: ClassInfo | null,
  name: string,
  accessor: boolean,
): boolean {
  const declared = (key: string): boolean => {
    const found = lowerer.findMethodOn(base, key);
    return found !== null && !found.sig.abstract && found.declarer.decl !== null;
  };
  return accessor ? declared(`get:${name}`) || declared(`set:${name}`) : declared(name);
}

/** The nearest GENERIC-method declaration of `name` at/above `info` —
 * findMethodOn's twin over the genericMethods tables. */
export function findGenericMethodOn(
  lowerer: Lowerer,
  info: ClassInfo | null,
  name: string,
): { declarer: ClassInfo; info: GenericFnInfo } | null {
  for (let c = info; c; c = c.base) {
    const gm = c.genericMethods?.get(name);
    if (gm) return { declarer: c, info: gm };
  }
  return null;
}

/** True when some STRICT descendant of `info` re-declares the generic
 * method `name` — overrideBelow's twin: generic methods have no vtable
 * slot, so a call that could reach an override compiles only when the
 * receiver's runtime class is statically exact. */
export function genericOverrideBelow(info: ClassInfo, name: string): boolean {
  return info.subclasses.some(
    (s) => s.genericMethods?.has(name) === true || genericOverrideBelow(s, name),
  );
}

/** Discover inherited data writes before any base storage ABI is chosen.
 * The checker does not widen a base field for assignments in JS subclasses. */
export function collectInheritedJsFieldWrites(
  lowerer: Lowerer,
  files: readonly ts.SourceFile[],
): void {
  for (const file of files) {
    if (!isJsSourceFile(file)) continue;
    ts.walkPreorder(file, (node) => {
      if (
        (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) ||
        !node.heritageClauses?.nodes.length
      )
        return;
      const writes = new Map<string, (ts.Expression | null)[]>();
      const addWrite = (name: string, expression: ts.Expression | null): void => {
        const existing = writes.get(name);
        if (existing) existing.push(expression);
        else writes.set(name, [expression]);
      };
      const scan = (part: ts.Node): void => {
        if (
          ts.isClassDeclaration(part) ||
          ts.isClassExpression(part) ||
          (ts.isFunctionLike(part) && !ts.isArrowFunction(part))
        )
          return;
        if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const left = part.left;
          if (
            ts.isPropertyAccessExpression(left) &&
            left.expression.kind === ts.SyntaxKind.ThisKeyword
          )
            addWrite(left.name.text, part.right);
          else if (
            ts.isElementAccessExpression(left) &&
            left.expression.kind === ts.SyntaxKind.ThisKeyword
          ) {
            const name = lowerer.foldedStringKeyOf(left.argumentExpression);
            if (name !== null) addWrite(name, part.right);
          }
        }
        ts.forEachChild(part, scan);
      };
      for (const member of node.members.nodes) {
        if (
          member.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
        )
          continue;
        if (ts.isPropertyDeclaration(member)) {
          const name = ts.isPrivateIdentifier(member.name)
            ? null
            : classMemberNameOf(lowerer, member.name);
          if (name !== null) addWrite(name, member.initializer ?? null);
          if (member.initializer) scan(member.initializer);
        }
        if (
          ts.isConstructorDeclaration(member) ||
          ts.isMethodDeclaration(member) ||
          ts.isAccessor(member)
        ) {
          if (member.body) scan(member.body);
        }
      }
      if (writes.size === 0) return;
      const symbol = lowerer.typeOf(node).getSymbol();
      const instance = symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : null;
      const seen = new Set<ts.Type>();
      const markBases = (type: ts.Type): void => {
        const target = type.isTypeReference() ? type.getTarget() : type;
        if (!target?.isClassOrInterface() || seen.has(target)) return;
        seen.add(target);
        for (const base of lowerer.checker.getBaseTypes(target)) {
          for (const [name, expressions] of writes) {
            const property = lowerer.checker.getPropertyOfType(base, name);
            for (const declaration of property ? property.declarations : []) {
              if (ts.isMethodDeclaration(declaration) || ts.isAccessor(declaration)) continue;
              let owner: ts.Node | undefined = declaration.parent;
              while (owner && !ts.isClassDeclaration(owner) && !ts.isClassExpression(owner))
                owner = owner.parent;
              if (
                !owner ||
                (!ts.isClassDeclaration(owner) && !ts.isClassExpression(owner)) ||
                !isJsSourceFile(ts.getSourceFileOfNode(owner))
              )
                continue;
              let fields = lowerer.inheritedJsFieldWrites.get(owner);
              if (!fields) lowerer.inheritedJsFieldWrites.set(owner, (fields = new Map()));
              const existing = fields.get(name);
              if (existing) existing.push(...expressions);
              else fields.set(name, [...expressions]);
            }
          }
          markBases(base);
        }
      };
      if (instance) markBases(instance);
    });
  }
}

/** Discover overrides before choosing inferred method ABIs. Class collection
 * visits bases first, including imported bases and class expressions, so the
 * collected subclass graph cannot answer this question yet. The checker
 * hierarchy identifies the original declarations through aliases as well. */
export function collectVirtualJsMethods(lowerer: Lowerer, files: readonly ts.SourceFile[]): void {
  const families: [ts.MethodDeclaration, ts.MethodDeclaration][] = [];
  lowerer.speculativeTypeQueries(() => collectClassMethodMutations(lowerer, files));
  // Every declaration these walks look for lives in a JavaScript source, so a
  // program with none cannot have one: skip the per-base, per-member checker
  // queries, which are O(classes x ancestors x members) on a deep chain. The
  // whole program counts, not only the lowered files: a JavaScript package's
  // type-included sources declare the bases a TypeScript class may override.
  const hasJsSources = lowerer.program.getSourceFiles().some((sf) => isJsSourceFile(sf));
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const accessors = node.members.nodes.filter(
        (member): member is ts.GetAccessorDeclaration | ts.SetAccessorDeclaration =>
          (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
          ts.isIdentifier(member.name) &&
          !member.modifiers?.nodes.some(
            (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
          ),
      );
      if (
        hasJsSources &&
        node.heritageClauses?.nodes.length &&
        accessors.length &&
        isJsSourceFile(ts.getSourceFileOfNode(node))
      ) {
        const symbol = lowerer.typeOf(node).getSymbol();
        const instance = symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : null;
        const seen = new Set<ts.Type>();
        const markAccessors = (type: ts.Type): void => {
          const target = type.isTypeReference() ? type.getTarget() : type;
          if (!target?.isClassOrInterface() || seen.has(target)) return;
          seen.add(target);
          for (const base of lowerer.checker.getBaseTypes(target)) {
            for (const member of accessors) {
              if (!ts.isIdentifier(member.name)) continue;
              const property = lowerer.checker.getPropertyOfType(base, member.name.text);
              for (const declaration of property ? property.declarations : []) {
                if (
                  (ts.isGetAccessorDeclaration(declaration) ||
                    ts.isSetAccessorDeclaration(declaration)) &&
                  isJsSourceFile(ts.getSourceFileOfNode(declaration))
                ) {
                  lowerer.checkedVirtualJsAccessors.add(declaration);
                  lowerer.checkedVirtualJsAccessors.add(member);
                  for (const twin of node.members.nodes)
                    if (
                      (ts.isGetAccessorDeclaration(twin) || ts.isSetAccessorDeclaration(twin)) &&
                      ts.isIdentifier(twin.name) &&
                      twin.name.text === member.name.text
                    )
                      lowerer.checkedVirtualJsAccessors.add(twin);
                }
              }
            }
            markAccessors(base);
          }
        };
        if (instance) markAccessors(instance);
      }
      const members = node.members.nodes.filter(
        (member): member is ts.MethodDeclaration =>
          ts.isMethodDeclaration(member) &&
          ts.isIdentifier(member.name) &&
          !member.modifiers?.nodes.some(
            (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
          ),
      );
      if (hasJsSources && node.heritageClauses?.nodes.length && members.length > 0) {
        const symbol = lowerer.typeOf(node).getSymbol();
        const instance = symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : null;
        const seen = new Set<ts.Type>();
        const markBases = (type: ts.Type): void => {
          const target = type.isTypeReference() ? type.getTarget() : type;
          if (target === undefined || !target.isClassOrInterface() || seen.has(target)) return;
          seen.add(target);
          for (const base of lowerer.checker.getBaseTypes(target)) {
            for (const member of members) {
              if (!ts.isIdentifier(member.name)) continue;
              const property = lowerer.checker.getPropertyOfType(base, member.name.text);
              for (const declaration of property ? property.declarations : []) {
                if (
                  ts.isMethodDeclaration(declaration) &&
                  isJsSourceFile(ts.getSourceFileOfNode(declaration)) &&
                  checkedJsOverride(lowerer, declaration, member)
                ) {
                  // A checked override pair dispatches through the vtable,
                  // so neither side may become an implicit generic.
                  lowerer.checkedJsOverrideMethods.add(declaration);
                  lowerer.checkedJsOverrideMethods.add(member);
                }
                if (
                  ts.isMethodDeclaration(declaration) &&
                  isJsSourceFile(ts.getSourceFileOfNode(declaration)) &&
                  !checkedJsOverride(lowerer, declaration, member)
                ) {
                  lowerer.virtualJsMethods.add(declaration);
                  if (
                    isJsSourceFile(ts.getSourceFileOfNode(member)) &&
                    !member.typeParameters?.nodes &&
                    !member.asteriskToken &&
                    !member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
                    !bodyReadsArguments(member) &&
                    member.parameters.nodes.every((p) => !p.dotDotDotToken)
                  ) {
                    lowerer.virtualJsMethodArity.set(
                      declaration,
                      Math.max(
                        lowerer.virtualJsMethodArity.get(declaration) ?? 0,
                        member.parameters.nodes.length,
                      ),
                    );
                    const checked =
                      !declaration.typeParameters?.nodes &&
                      !declaration.asteriskToken &&
                      !declaration.modifiers?.nodes.some(
                        (m) => m.kind === ts.SyntaxKind.AsyncKeyword,
                      ) &&
                      !bodyReadsArguments(declaration) &&
                      [...member.parameters.nodes, ...declaration.parameters.nodes].every(
                        (p) => !p.dotDotDotToken,
                      );
                    if (checked) {
                      lowerer.checkedVirtualJsMethods.add(declaration);
                      lowerer.checkedVirtualJsMethods.add(member);
                      families.push([declaration, member]);
                    }
                  }
                }
              }
            }
            markBases(base);
          }
        };
        if (instance) markBases(instance);
      }
    }
  };
  for (const file of files) ts.walkPreorder(file, visit);
  for (const member of lowerer.checkedVirtualJsMethods) {
    const scan = (node: ts.Node): void => {
      if (node !== member && ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression)
        lowerer.checkedVirtualJsValueReturns.add(member);
      ts.forEachChild(node, scan);
    };
    scan(member);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [base, derived] of families) {
      if (
        !lowerer.checkedVirtualJsValueReturns.has(base) &&
        !lowerer.checkedVirtualJsValueReturns.has(derived)
      )
        continue;
      for (const member of [base, derived])
        if (!lowerer.checkedVirtualJsValueReturns.has(member)) {
          lowerer.checkedVirtualJsValueReturns.add(member);
          changed = true;
        }
    }
  }
}

/** An override whose base and overriding methods are in files TypeScript
 * checks and document every parameter: TypeScript checks the override
 * against its base, so both keep their declared signatures, as in
 * TypeScript classes. */
function checkedJsOverride(
  lowerer: Lowerer,
  base: ts.MethodDeclaration,
  member: ts.MethodDeclaration,
): boolean {
  return [base, member].every(
    (method) =>
      (lowerer.checkedJsFile(ts.getSourceFileOfNode(method)) || shapeOverlayAnnotated(method)) &&
      method.parameters.nodes.every(documentedParameter),
  );
}

/** The receiver's EXACT runtime class, when the expression proves it: a
 * `new C(...)` expression directly, or a const binding initialized with
 * one (the binding can never be reassigned to a subclass instance).
 * The class is read off the mapped INITIALIZER type — a `const b: Base =
 * new D()` receiver is exactly D, not its annotation. Distinct from
 * exactClassOfReceiver, which answers for CLASS-VALUE receivers. */
export function exactInstanceClassOf(lowerer: Lowerer, expr: ts.Expression): ClassInfo | null {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const classOfNew = (n: ts.Expression): ClassInfo | null => {
    if (!ts.isNewExpression(n)) return null;
    const t = lowerer.mapTypeOf(lowerer.typeOf(n));
    return t?.kind === "object" ? (lowerer.classes.get(t.className) ?? null) : null;
  };
  const direct = classOfNew(e);
  if (direct) return direct;
  if (!ts.isIdentifier(e)) return null;
  const symbol = lowerer.resolveValueSymbol(e);
  const decl = symbol ? symbol.valueDeclaration : undefined;
  if (
    !decl ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined ||
    !ts.isVariableDeclarationList(decl.parent) ||
    (decl.parent.flags & ts.NodeFlags.Const) === 0
  ) {
    return null;
  }
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  return classOfNew(init);
}

/** `const r: Repo = new MemRepo()` where EVERY member of the annotation's
 * checker type is a generic-callable method (`interface Repo { get<T>(id:
 * string): T }`): the record shape maps EMPTY — generic members are
 * excluded (no closure slot can hold a generic function) — so the
 * copy-reshape width coercion would DROP the exact class the method
 * calls monomorphize against, and in JS the binding IS the instance (no
 * copy exists). The binding keeps the initializer's class
 * representation instead: generic-method calls resolve like class-typed
 * receivers (exactInstanceClassOf reads the same const+new discipline),
 * and uses that want the empty record width-coerce at the use site.
 * Const + direct `new` only — a reassignable binding or a produced
 * value keeps today's record story and its fences. */
export function genericIfaceBindingKeepsClass(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
  declaredType: IrType,
): boolean {
  if (declaredType.kind !== "record" && declaredType.kind !== "dyn") return false;
  if (!ts.isIdentifier(decl.name) || decl.initializer === undefined || decl.type === undefined)
    return false;
  if ((ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0) return false;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isNewExpression(init)) return false;
  const annT = lowerer.typeOf(decl.name);
  const props = lowerer.checker.getPropertiesOfType(annT);
  if (props.length === 0) return false;
  if (declaredType.kind === "dyn")
    return (
      lowerer.classImplementedProtocol(annT) &&
      props.some((property) =>
        isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(property), lowerer.checker),
      )
    );
  const shape = lowerer.shapes.get(declaredType.shapeId);
  if (!shape || shape.fields.length > 0 || shape.indexValue !== undefined || shape.tuple === true)
    return false;
  return props.every((p) =>
    isGenericCallableMemberType(lowerer.checker.getTypeOfSymbol(p), lowerer.checker),
  );
}

/** `recv.m<T>(args)` — a GENERIC method call, dispatched STATICALLY: the
 * checker's resolved signature (type arguments substituted, inferred or
 * explicit) keys one instantiation of the nearest declarer's body, and
 * the call is a direct `call` of `%C.m%n` over the (up/down)cast
 * receiver. No per-instantiation vtable slots exist, so a receiver whose
 * runtime class could OVERRIDE the method (genericOverrideBelow) must be
 * statically exact (exactInstanceClassOf) — the override set then
 * resolves at compile time — or fences by name. */
export function lowerClassGenericMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  recvInfo: ClassInfo,
  found: { declarer: ClassInfo; info: GenericFnInfo },
  recvIr?: IrExpr,
  /** The resolved signature covers an inherited parameter list the override
   * shortens (see genericCallInstance). */
  allowShorterDeclaration = false,
): IrExpr {
  const name = access.name.text;
  let { declarer, info } = found;
  if (genericOverrideBelow(recvInfo, name)) {
    const exact = exactInstanceClassOf(lowerer, access.expression);
    const refound = exact ? findGenericMethodOn(lowerer, exact, name) : null;
    if (!refound) {
      lowerer.unsupported(
        "SC1090",
        call,
        `calling the generic method '${name}' through a receiver whose runtime class may override it (a subclass of '${recvInfo.def.name.replace(/^%|^%m\d+\./, "")}' redeclares it and generic methods dispatch statically — bind the receiver to a const initialized with its 'new' expression)`,
      );
    }
    ({ declarer, info } = refound);
  }
  // Implicit-any methods instantiate over the call's ARGUMENT types
  // (there is no resolved generic signature — the untyped params are the
  // type parameters); everything else about the dispatch — static
  // resolution, the exactness rule above — is the generic story.
  const instance = info.implicitParams
    ? implicitCallInstance(lowerer, call, info)
    : genericCallInstance(lowerer, call, info, allowShorterDeclaration);
  const receiver = recvIr ?? lowerer.lowerExpr(access.expression);
  const loc = locOf(call);
  // The declarer sits at/above the receiver's static class on the plain
  // path; the EXACT path can land below it (a base-typed const provably
  // holding the subclass) — that direction is the checker-grade downcast
  // (the exactness proof is static, stronger than an instanceof guard).
  const thisArg =
    receiver.type.kind === "object" &&
    isSubclassOf(lowerer, declarer.def.name, receiver.type.className)
      ? {
          kind: "downcast" as const,
          value: receiver,
          type: { kind: "object" as const, className: declarer.def.name },
          loc,
        }
      : upcastTo(lowerer, receiver, declarer.def.name);
  // A base-typed Array call may supply the inherited parameters the override
  // shortens (map's thisArg). The override ignores them, but Node evaluates
  // them, so they are lowered in source order and only their effects remain.
  const surplus = allowShorterDeclaration && call.arguments.nodes.length > instance.params.length;
  const held: IrStmt[] = [];
  const args: IrExpr[] =
    surplus &&
    instance.params.every((shape) => shape.mode === "required") &&
    !call.arguments.nodes.some(ts.isSpreadElement)
      ? (() => {
          const values = call.arguments.nodes.map((node) => {
            const value = lowerer.lowerExpr(node);
            const local = lowerer.declareHiddenLocal("%genericArg", value.type);
            held.push({ kind: "varDecl", localId: local.id, init: value, loc });
            return { node, local, value };
          });
          return instance.params.map((shape, i) => {
            const entry = values[i]!;
            return lowerer.coerceInto(
              entry.node,
              varRef(entry.local.id, entry.value.type, loc),
              shape.type,
            );
          });
        })()
      : lowerer.completeArgs(call.arguments.nodes, instance.params, loc, call);
  let result: IrExpr = {
    kind: "call",
    callee: instance.name,
    args: [thisArg, ...args],
    type: instance.returnType,
    loc,
  };
  if (held.length > 0) result = { kind: "seqExpr", stmts: held, result, type: result.type, loc };
  // A fluent JavaScript method (every return ends in `this`, jose's claim
  // setters) answers the receiver: the instance returns the declarer's
  // class, a used result's checker type is the receiver's subclass.
  if (
    result.type.kind === "object" &&
    !ts.isExpressionStatement(call.parent) &&
    ts.isMethodDeclaration(info.decl) &&
    isJsSourceFile(ts.getSourceFileOfNode(info.decl)) &&
    returnsOnlyThisValue(info.decl)
  ) {
    return lowerer.maybeNarrow(result, call);
  }
  return result;
}

/** Wraps a derived-class expression in an upcast when the target base
 * class differs (a no-op reinterpret at runtime; keeps IR types exact). */
export function upcastTo(lowerer: Lowerer, expr: IrExpr, className: string): IrExpr {
  if (expr.type.kind === "object" && expr.type.className !== className) {
    // A value lowered at an ANCESTOR of the class the site needs (a
    // fluent `this` result whose lowering kept the method's declaring
    // class, the receiver of the next call in a chain): the checker
    // vouches for the subclass, so the bridge is the verified downcast,
    // never an upcast the validator rejects (an internal error before).
    if (
      !lowerer.isSubclassOf(expr.type.className, className) &&
      lowerer.isSubclassOf(className, expr.type.className)
    ) {
      return { kind: "downcast", value: expr, type: { kind: "object", className }, loc: expr.loc };
    }
    return { kind: "upcast", value: expr, type: { kind: "object", className }, loc: expr.loc };
  }
  return expr;
}

/** Constructor and methods become module functions `%C.name` whose first
 * param is `this`. Field initializers run in declaration order at the top
 * of a base class's constructor; a derived class's run right after its
 * super() call returns (tsc/JS initialization order). Reachability gates
 * each member independently: an unreached method body never lowers and
 * never emits (pinned by the corpus), while every override a reachable
 * virtualCall can dispatch to was marked by the discovery pass. */
/** True when a MIXIN class's constructor is the pure forwarding shape:
 * exactly one rest parameter, `super(...args)` as the first statement,
 * and no other reference to the parameter — the one rest-constructor
 * form with an exact static story under monomorphization (the
 * instantiation adopts the base's ABI; see collectClassShapeInner). */
function mixinForwardingCtor(lowerer: Lowerer, ctor: ts.ConstructorDeclaration): boolean {
  if (ctor.parameters.nodes.length !== 1 || !ctor.body) return false;
  const p = ctor.parameters.nodes[0]!;
  if (!p.dotDotDotToken || !ts.isIdentifier(p.name)) return false;
  const paramName = p.name;
  const paramSym = lowerer.checker.getSymbolAtLocation(paramName);
  if (!paramSym) return false;
  const first = ctor.body.statements.nodes[0];
  if (!first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression))
    return false;
  const call = first.expression;
  if (call.expression.kind !== ts.SyntaxKind.SuperKeyword) return false;
  if (call.arguments.nodes.length !== 1) return false;
  const a = call.arguments.nodes[0]!;
  if (!ts.isSpreadElement(a) || !ts.isIdentifier(a.expression)) return false;
  const spreadIdent = a.expression;
  if (lowerer.checker.getSymbolAtLocation(spreadIdent) !== paramSym) return false;
  let extraRef = false;
  ts.walkPreorder(ctor.body, (n) => {
    if (n === spreadIdent) return undefined;
    if (
      ts.isIdentifier(n) &&
      n.text === paramName.text &&
      lowerer.checker.getSymbolAtLocation(n) === paramSym
    ) {
      extraRef = true;
      return "stop";
    }
    return undefined;
  });
  return !extraRef;
}

export function lowerClassMembers(lowerer: Lowerer, info: ClassInfo): IrFunction[] {
  // Local class bodies are lowered when their expression captures its
  // lexical environment. Type collection alone can discover a class in
  // an owner skipped by the coverage remainder; it must not relower the
  // constructor without that environment.
  if (info.localClass && info.localClass.context === null) {
    return [...info.localClass.bodies.values()];
  }
  const out: IrFunction[] = [];
  const className = info.def.name;
  // Generic-class INSTANTIATIONS (and mixin instantiations) are
  // demand-driven like generic-fn instances, not reachability units:
  // they are never registered as units, so wantBody's name-keyed gate
  // cannot apply — every member of a demanded instantiation lowers.
  const always =
    info.genericInstance !== undefined ||
    info.mixinInstance !== undefined ||
    info.localClass !== undefined;
  // A FAMILY has no constructor function at all (nothing constructs it;
  // construction resolves to instantiations) and declares no instance
  // members — only its statics lower below.
  // A poison OUTSIDE the per-statement catches (a fenced parameter
  // default — declareParams lowers it before any statement-level catch
  // exists): the diagnostic is recorded — the member skips like a
  // signature-blocked function (lowerStaticMethod's rule) instead of
  // crashing the whole lowering.
  if (!info.generic && (always || lowerer.wantBody(`%${className}.constructor`))) {
    const diagsBefore = lowerer.diags.length;
    try {
      out.push(lowerer.lowerClassCtor(info));
      if (info.extendsArray) {
        const fields = arrayClassFieldsFn(lowerer, info);
        if (fields) out.push(fields);
        const species = arrayClassSpeciesFn(lowerer, info);
        if (species) out.push(species);
      }
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      if (info.decl && isJsSourceFile(ts.getSourceFileOfNode(info.decl))) {
        const types: IrType[] = [
          { kind: "object", className },
          ...info.ctorParams.map((param) => param.type),
        ];
        const fallback = lowerer.deferToRuntimeFence(diagsBefore, info.ctor ?? info.decl, {
          kind: "function",
          name: `%${className}.constructor`,
          returnType: VOID,
          params: types.map((type, index) => ({
            localId: `p.${index}`,
            name: index === 0 ? "this" : `p${index}`,
            type,
          })),
        });
        if (fallback) out.push(fallback);
      }
    }
  }
  for (const { mName, member } of lowerer.classMethodMembers(info)) {
    if (!always && !lowerer.wantBody(`%${className}.${mName}`)) continue;
    try {
      const fn = lowerer.lowerClassMethodMember(
        info,
        member,
        info.installedMethods?.get(mName) === member ? mName : undefined,
      );
      if (fn) out.push(fn);
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
    }
  }
  if (info.staticMethods)
    for (const [name] of info.staticMethods) {
      if (!lowerer.wantBody(`%${className}.static:${name}`)) continue;
      const fn = lowerStaticMethod(lowerer, info, name);
      if (fn) out.push(fn);
    }
  for (const prop of info.throwingSetters) {
    if (always || lowerer.wantBody(`%${className}.set:${prop}`))
      out.push(lowerer.throwingSetterFn(info, prop));
  }
  return out;
}

/** The constructor function `%C.constructor`. Synthesized when absent: a
 * base class runs just its field initializers; a derived class inherits
 * the base's signature — forward every param to super(), then run own
 * field initializers. */
export function lowerClassCtor(lowerer: Lowerer, info: ClassInfo): IrFunction {
  if (info.extendsArray) {
    lowerer.noteEdge(`%${info.def.name}.arrayFields`);
    lowerer.noteEdge(`%${info.def.name}.species`);
  }
  const cached = info.localClass?.bodies.get(`%${info.def.name}.constructor`);
  if (cached) return cached;
  return withInstanceBindings(lowerer, info, () => lowerClassCtorInner(lowerer, info));
}

function classCaptureParams(info: ClassInfo, context: FnCtx): Pick<IrFunction, "classCaptures"> {
  if (!info.localClass) return {};
  const environment = info.localClass.context;
  if (!environment)
    throw new InternalCompilerError("local class lowered outside its lexical environment");
  return {
    classCaptures: (context.captures ?? []).map((capture, index) => {
      if (!capture) throw new InternalCompilerError("missing local class capture");
      return {
        ...capture,
        slot: environment.captures!.findIndex(
          (entry) => entry.localId === context.captureSources[index],
        ),
      };
    }),
  };
}

/** Whether a constructor's own body (nested functions and classes excluded)
 * has a `finally` block: the only site that reads the value-return flag. */
function hasOwnFinallyBlock(ctor: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionLike(node) || ts.isClassLikeDeclaration(node)) return;
    if (ts.isTryStatement(node) && node.finallyBlock !== undefined) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(ctor, visit);
  return found;
}

/** The construction body of a class whose base has no subclass layout
 * (fencesConstructionOnly): the refusal, thrown where the constructor runs. */
function fencedConstructionStmt(info: ClassInfo, loc: SrcLoc): IrStmt {
  const diag = info.fencedConstruction!;
  return {
    kind: "runtimeFence",
    code: diag.code,
    message: `${diag.message} [${diag.code}]`,
    loc,
  };
}

/** The argument slots a fenced construction's call site fills but its
 * parameter declarations do not name: the variadic dynamic pack of a
 * parameterless (or short) list, whose arguments Node evaluates before the
 * construction throws, and the `%arguments` array a constructor that reads
 * its argument list asked for. Both follow the declared parameters. */
function declareFencedArgumentPack(
  lowerer: Lowerer,
  info: ClassInfo,
  ctor: ts.ConstructorDeclaration | null,
  params: IrParam[],
): void {
  const declared = (ctor?.parameters.nodes ?? []).filter((p) => !isThisParameter(p)).length;
  // declareParams binds one IR slot per declaration (a pattern parameter
  // owns one too), so a shape past that count is the pack's.
  if (info.ctorParams.length <= declared) return;
  const shape = info.ctorParams.at(-1)!;
  if (shape.mode === "arguments") {
    const local = lowerer.declareHiddenLocal("%arguments", DYN);
    params.push({ localId: local.id, name: local.name, type: DYN });
    lowerer.ctx.argumentsLocal = local;
    return;
  }
  if (shape.mode === "dynRest") {
    const local = lowerer.declareHiddenLocal("%rest", DYN);
    params.push({ localId: local.id, name: local.name, type: DYN });
  }
}

function lowerClassCtorInner(lowerer: Lowerer, info: ClassInfo): IrFunction {
  const className = info.def.name;
  const thisType: IrType = { kind: "object", className };
  const prevClass = lowerer.currentClass;
  lowerer.currentClass = info;
  lowerer.fnStack.push(newFnCtx(info.localClass !== undefined, null, null, VOID));
  try {
    const thisLocal = lowerer.declareThis(thisType);
    const params: IrParam[] = [{ localId: thisLocal.id, name: "this", type: thisType }];
    const body: IrStmt[] = [];
    // A base constructor that can return an existing instance rebinds this
    // constructor's `this` (constructor-returns.ts superIntoResultSlot):
    // `this` is a local the allocated instance initializes, and the
    // instance the constructor ends with is published where it finishes.
    // Every other constructor keeps `this` as its parameter.
    // A function-local class constructs through its own environment, which
    // has no result slot: its `super()` keeps the earlier contract.
    const allocated: IrLocal | null =
      info.localClass === undefined && rebindingBase(lowerer, info) !== null
        ? { id: "%allocated.0", name: "%allocated", type: thisType, mutable: false }
        : null;
    if (allocated !== null) {
      const loc = locOf(info.ctor ?? info.decl!);
      lowerer.ctx.locals.push(allocated);
      thisLocal.mutable = true;
      params[0] = { localId: allocated.id, name: "this", type: thisType };
      body.push({
        kind: "varDecl",
        localId: thisLocal.id,
        init: varRef(allocated.id, thisType, loc),
        loc,
      });
      const publish = () => [publishConstructorResult(lowerer, info, thisLocal, loc)];
      // A value return publishes the instance it answers itself
      // (constructor-returns.ts lowerConstructorReturn), so a `finally`
      // republishes this constructor's `this` only when no value return of
      // this construction did. A finalizer that constructs the same class
      // consumes whatever the class's result slot held, so a constructor
      // finishing on the path that answers its own `this` publishes it
      // again afterwards, while a value return's answer is left as it is.
      const returnsValue = (constructorReturnPlan(lowerer, info)?.returns.size ?? 0) !== 0;
      const ctorBody = info.ctor?.body;
      const needsValueFlag = returnsValue && ctorBody !== undefined && hasOwnFinallyBlock(ctorBody);
      let valueReturn: IrLocal | null = null;
      if (needsValueFlag) {
        valueReturn = { id: "%valueReturn.0", name: "%valueReturn", type: BOOL, mutable: true };
        lowerer.ctx.locals.push(valueReturn);
        body.push({
          kind: "varDecl",
          localId: valueReturn.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        });
        lowerer.ctx.constructorValueReturn = valueReturn;
      }
      lowerer.ctx.constructorEpilogue = (site) =>
        site === "finally" && valueReturn !== null
          ? [
              {
                kind: "if",
                cond: {
                  kind: "unary",
                  op: "!",
                  operand: varRef(valueReturn.id, BOOL, loc),
                  type: BOOL,
                  loc,
                },
                then: publish(),
                else_: null,
                loc,
              },
            ]
          : publish();
    }
    // A construction nested in this constructor's argument evaluation can
    // have been abandoned after publishing its instance (a `finally` that
    // throws after its return): clear the class's result slot once this
    // constructor runs, so the read that follows it cannot answer that
    // instance (constructor-returns.ts constructorEntrySlot).
    const entrySlot = constructorEntrySlot(lowerer, info);
    if (entrySlot !== null) {
      const clearLoc = locOf(info.ctor ?? info.decl!);
      body.push({
        kind: "assign",
        localId: entrySlot.id,
        value: lowerer.wrappedUndefined(entrySlot.type, clearLoc)!,
        loc: clearLoc,
      });
    }
    // A derived constructor that can return a primitive records the pending
    // TypeError for the construction site to raise. Drop a stale record on
    // entry: a `finally` that throws after the return abandons the
    // construction before any site reads it.
    const pendingPrimitive = constructorPrimitiveFlag(lowerer, info);
    if (pendingPrimitive !== null) {
      const clearLoc = locOf(info.ctor ?? info.decl!);
      body.push({
        kind: "assign",
        localId: pendingPrimitive.id,
        value: { kind: "boolLit", value: false, type: BOOL, loc: clearLoc },
        loc: clearLoc,
      });
    }
    // The same for a foreign result (constructor-returns.ts): the flag
    // means "this construction's constructor returned another object".
    const pendingForeign = constructorForeignFlag(lowerer, info);
    if (pendingForeign !== null) {
      const clearLoc = locOf(info.ctor ?? info.decl!);
      body.push({
        kind: "assign",
        localId: pendingForeign.id,
        value: { kind: "boolLit", value: false, type: BOOL, loc: clearLoc },
        loc: clearLoc,
      });
    }
    // The construction-relevant base: generic families are transparent
    // (an instantiation of a base-less generic class IS a base class —
    // its source has no super()).
    const ctorBase = superBaseOf(info);
    if (info.ctor && info.mixinInstance?.forwardingCtor) {
      // The mixin FORWARDING constructor: the declared rest parameter
      // never materializes — the ABI is the base's (synthetic params,
      // the synthesized-ctor rule), `super(...args)` forwards them
      // unchanged, and the remaining statements lower normally.
      const loc = locOf(info.ctor);
      const forward: IrExpr[] = info.ctorParams.map((shape, i) => {
        const local: IrLocal = {
          id: `arg${i}.0`,
          name: `arg${i}`,
          type: shape.type,
          mutable: false,
        };
        lowerer.ctx.locals.push(local);
        params.push({ localId: local.id, name: local.name, type: shape.type });
        return { kind: "varRef", localId: local.id, type: shape.type, loc };
      });
      body.push(...lowerer.lowerDerivedCtorBody(info, thisLocal, forward));
    } else if (info.ctor) {
      if (info.fencedConstruction !== undefined) {
        // Construction throws, but the call site still passes this
        // constructor's declared ABI (its parameters are part of the class's
        // type, and Node evaluates the arguments and the defaults before the
        // body runs), so the fence keeps the parameter list. A declared
        // parameter list shorter than the ABI ends in the variadic dynamic
        // pack the call site passes the surplus arguments in (the ctorParams
        // rule for a fenced construction).
        const declared = lowerer.declareParams(info.ctor.parameters.nodes, info.ctorParams);
        params.push(...declared.params);
        declareFencedArgumentPack(lowerer, info, info.ctor, params);
        body.push(...declared.prologue);
        body.push(fencedConstructionStmt(info, locOf(info.ctor)));
      } else {
        // The default-param prologue runs FIRST — before field initializers
        // and (in a derived class) before super(): JS evaluates parameter
        // defaults on entry, ahead of everything the body does.
        const declared = lowerer.declareParams(info.ctor.parameters.nodes, info.ctorParams);
        params.push(...declared.params);
        if (info.ctorParams.at(-1)?.mode === "arguments") {
          const local = lowerer.declareHiddenLocal("%arguments", DYN);
          params.push({ localId: local.id, name: local.name, type: DYN });
          lowerer.ctx.argumentsLocal = local;
        }
        body.push(...declared.prologue);
        if (!ctorBase && !info.callableBase && !info.extendsDate && !info.extendsArray) {
          // Node's base-class order: field initializers run at the start
          // of construction, the parameter-property assignments open the
          // constructor body (probed — a field initializer reading a
          // parameter property sees undefined).
          body.push(...ownFieldAndParamPropInitStmts(lowerer, info, thisLocal));
          if (info.ctor.body) body.push(...lowerer.lowerStmts(info.ctor.body.statements.nodes));
        } else if (info.ctor.body) {
          body.push(...lowerer.lowerDerivedCtorBody(info, thisLocal));
        }
      }
    } else if (info.fencedConstruction !== undefined) {
      // A class without a constructor of its own: Node's synthesized
      // constructor forwards to the base, and the base has no subclass layout,
      // so construction throws the refusal. The synthesized `(...args)` ABI
      // still takes them: the call site evaluates every argument in order and
      // passes them as the variadic dynamic pack.
      declareFencedArgumentPack(lowerer, info, null, params);
      body.push(fencedConstructionStmt(info, locOf(info.decl!)));
    } else {
      if (ctorBase || info.callableBase || info.extendsDate || info.extendsArray) {
        // Synthetic forwarding params (the inherited ABI signature).
        // Nothing references them by symbol — only the super call below,
        // which forwards the already-completed values UNCHANGED (defaults
        // apply in the base constructor's own prologue, never twice).
        const loc = locOf(info.decl!);
        const superArgs: IrExpr[] = info.ctorParams.map((shape, i) => {
          const local: IrLocal = {
            id: `arg${i}.0`,
            name: `arg${i}`,
            type: shape.type,
            mutable: false,
          };
          lowerer.ctx.locals.push(local);
          params.push({ localId: local.id, name: local.name, type: shape.type });
          return { kind: "varRef", localId: local.id, type: shape.type, loc };
        });
        try {
          body.push(lowerer.superCallStmt(info, thisLocal, superArgs, loc));
        } catch (e) {
          // A synthesized super() can fence (a stream base whose
          // underscore methods have no lowering): the diagnostic was
          // pushed; the half-initialized ctor stays out of the body.
          if (!(e instanceof PoisonError)) throw e;
        }
      } else if (info.ctorParams.length > 0) {
        // An AMBIENT class declares its constructor's ABI without an
        // implementation (the `declare class` shape). The parameters exist
        // so a call site passes and evaluates exactly what the declaration
        // publishes; the construction body is the field initialization.
        info.ctorParams.forEach((shape, i) => {
          const local: IrLocal = {
            id: `arg${i}.0`,
            name: `arg${i}`,
            type: shape.type,
            mutable: false,
          };
          lowerer.ctx.locals.push(local);
          params.push({ localId: local.id, name: local.name, type: shape.type });
        });
      }
      body.push(...lowerer.fieldInitStmts(info, thisLocal));
    }
    if (allocated !== null) body.push(...lowerer.ctx.constructorEpilogue!("return"));
    return {
      name: `%${className}.constructor`,
      params,
      returnType: VOID,
      locals: lowerer.ctx.locals,
      ...classCaptureParams(info, lowerer.ctx),
      body,
      loc: locOf(info.ctor ?? info.decl!),
    };
  } finally {
    lowerer.fnStack.pop();
    lowerer.currentClass = prevClass;
  }
}

/** The string keys a class declaration puts on its prototype: concrete
 * instance methods and accessors with literal names. Symbol-keyed,
 * private, static and abstract members are not prototype string keys. */
function classPrototypeNames(decl: ts.ClassLikeDeclaration): string[] {
  const names: string[] = [];
  for (const member of decl.members.nodes) {
    if (
      !ts.isMethodDeclaration(member) &&
      !ts.isGetAccessorDeclaration(member) &&
      !ts.isSetAccessorDeclaration(member)
    )
      continue;
    if (
      ts
        .getModifiers(member)
        ?.some(
          (m) => m.kind === ts.SyntaxKind.StaticKeyword || m.kind === ts.SyntaxKind.AbstractKeyword,
        )
    )
      continue;
    const name = member.name;
    let text: string | null = null;
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) text = name.text;
    else if (ts.isNumericLiteral(name)) text = String(Number(name.text));
    else if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression))
      text = name.expression.text;
    if (text !== null && !names.includes(text)) names.push(text);
  }
  return names;
}

/** The lowered method-map name of a class member: identifier text, a
 * COMPUTED name that folds to one compile-time string
 * (foldedStringKeyOf — the object-literal computed-key machinery
 * applied to method positions; tsc late-bound the member under exactly
 * that name), or a reserved `sym:*` slot for the well-known symbols the
 * compiler consumes as language protocols (iterator and explicit
 * resource management). These names are unspellable as user identifiers,
 * like the accessor `get:x` convention. Null for genuinely
 * runtime-keyed names — the computed-member fences stay. */
export function classMemberNameOf(lowerer: Lowerer, name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteralLike(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  // #private methods key by their spelled name ('#m') — '#' is
  // unspellable in public identifiers, the accessor-colon precedent.
  if (ts.isPrivateIdentifier(name)) return name.text;
  if (!ts.isComputedPropertyName(name)) return null;
  let e = name.expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isPropertyAccessExpression(e)) {
    const member = lowerer.stdlibGlobalMember(e, "Symbol");
    if (
      member === "iterator" ||
      member === "asyncIterator" ||
      member === "dispose" ||
      member === "asyncDispose" ||
      member === "toPrimitive" ||
      // A toStringTag field keeps its symbol field name; its accessor and
      // method forms take the method slot name.
      (member === "toStringTag" && !ts.isPropertyDeclaration(name.parent))
    ) {
      return `sym:${member}`;
    }
  }
  // A key spelled directly as `Symbol.for(<constant>)` names a registry
  // entry: its slot takes the same reserved name a module-scope symbol
  // binding of that name interns, so a method keyed this way is a method
  // of the class like any other. A key held in a binding keeps the
  // classSymbolKeyOf path below.
  {
    let e2 = name.expression;
    while (ts.isParenthesizedExpression(e2)) e2 = e2.expression;
    if (ts.isCallExpression(e2) && !e2.questionDotToken) {
      const callee = e2.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        !callee.questionDotToken &&
        ts.isIdentifier(callee.expression) &&
        lowerer.isStdlibGlobal(callee.expression, "Symbol") &&
        ts.isIdentifier(callee.name) &&
        callee.name.text === "for"
      ) {
        const arg = e2.arguments.nodes[0];
        const description = arg !== undefined && ts.isStringLiteralLike(arg) ? arg.text : null;
        if (description !== null && description !== "") return `%symbol:Symbol(${description})`;
      }
    }
  }
  return (
    classSymbolKeyOf(lowerer, name.expression)?.fieldName ??
    lowerer.foldedStringKeyOf(name.expression)
  );
}

/** A class type's ITERATOR PROTOCOL shape, statically resolved: the
 * receiver declares (or inherits) `[Symbol.iterator]()` (the
 * "sym:iterator" method slot) returning a class whose zero-parameter
 * `next()` returns a record with a `value` field and an optional
 * boolean `done` field (`{ value, done: false }` — the self-iterator
 * idiom returns `this`, so the iterator class is usually the receiver
 * itself). A MISSING done field never terminates — exactly JS, where
 * `undefined` is falsy forever (Node loops forever too; corpus
 * iterators of that shape are deliberately infinite). Iterator classes
 * declaring `return`/`throw` members stay out — the desugars below
 * never call IteratorClose, and skipping a declared return() without a
 * diagnostic would drop user cleanup. Null when the shape doesn't hold — callers
 * keep their fences. */
export interface ClassIteratorInfo {
  /** The `[Symbol.iterator]()` call's receiver class + its declarer. */
  className: string;
  /** The iterator's type (the method's return): a class instance, or a
   * record (an object literal) whose `next` field is a function. */
  iterT: IrType & ({ kind: "object" } | { kind: "record" });
  /** next()'s result record type. */
  resultT: IrType & { kind: "record" };
  valueT: IrType;
  /** False: no done field — the protocol never terminates. */
  hasDone: boolean;
  /** The iterator declares a zero-parameter return(), which a consumer
   * that stops before the end calls (IteratorClose). Only consumers that
   * ask for `close` see such iterators. */
  hasReturn: boolean;
}
/** A return() result type that is always an object: IteratorClose after a
 * break throws a TypeError for any other result, which these desugars do
 * not model. */
function objectResult(t: IrType): boolean {
  return t.kind === "record" || t.kind === "object";
}

/** What a class iterable's consumer handles: `records` accepts an
 * object-literal iterator; `close` accepts an iterator with return(),
 * which the consumer calls when it stops early (or never stops early). */
export interface ClassIteratorOptions {
  records?: boolean;
  close?: boolean;
}
export function classIteratorOf(
  lowerer: Lowerer,
  t: IrType,
  options: ClassIteratorOptions = {},
): ClassIteratorInfo | null {
  if (t.kind !== "object") return null;
  const info = lowerer.classes.get(t.className);
  if (!info) return null;
  const iter = findMethodOn(lowerer, info, "sym:iterator");
  if (!iter || iter.sig.params.length !== 0 || iter.sig.abstract === true) return null;
  const iterT = iter.sig.ret;
  let resultT: IrType;
  let hasReturn: boolean;
  if (iterT.kind === "object") {
    const itInfo = lowerer.classes.get(iterT.className);
    if (!itInfo) return null;
    // IteratorClose honesty: a declared return() would be called by JS on
    // abrupt completion, so only a consumer that closes takes it; for-of
    // never calls throw(), the other consumers refuse it.
    const close = findMethodOn(lowerer, itInfo, "return");
    if (
      close &&
      (!options.close ||
        close.sig.abstract === true ||
        close.sig.params.length !== 0 ||
        !objectResult(close.sig.ret))
    )
      return null;
    if (findMethodOn(lowerer, itInfo, "throw") && !options.close) return null;
    const next = findMethodOn(lowerer, itInfo, "next");
    if (!next || next.sig.params.length !== 0 || next.sig.abstract === true) return null;
    resultT = next.sig.ret;
    hasReturn = !!close;
  } else if (iterT.kind === "record" && options.records) {
    const fields = lowerer.shapes.get(iterT.shapeId)?.fields;
    const next = fields?.find((f) => f.name === "next")?.type;
    if (!next || next.kind !== "func" || next.params.length !== 0 || next.rest) return null;
    const close = fields?.find((f) => f.name === "return")?.type;
    if (
      close &&
      (!options.close ||
        close.kind !== "func" ||
        close.params.length !== 0 ||
        close.rest ||
        !objectResult(close.ret))
    )
      return null;
    resultT = next.ret;
    hasReturn = close !== undefined;
  } else return null;
  if (resultT.kind !== "record") return null;
  const shape = lowerer.shapes.get(resultT.shapeId);
  const value = shape?.fields.find((f) => f.name === "value");
  if (!shape || !value) return null;
  const done = shape.fields.find((f) => f.name === "done");
  if (done && done.type.kind !== "bool") return null;
  return {
    className: t.className,
    iterT,
    resultT,
    valueT: value.type,
    hasDone: done !== undefined,
    hasReturn,
  };
}

/** The `next` an object-literal iterator's protocol calls, read once when
 * the iterator opens: JS keeps the `next` it reads then in the iterator
 * record, so a `next` the iterator assigns while it runs is not called.
 * Null for an iterator class, whose `next` is a method. */
export function classIteratorNextRead(
  lowerer: Lowerer,
  cit: ClassIteratorInfo,
  itRef: IrExpr,
  loc: SrcLoc,
): (IrExpr & { type: IrType & { kind: "func" } }) | null {
  const iterT = cit.iterT;
  if (iterT.kind === "object") return null;
  const field = lowerer.shapes.get(iterT.shapeId)!.fields.find((f) => f.name === "next")!;
  return {
    kind: "recordGet",
    obj: itRef,
    shapeId: iterT.shapeId,
    field: "next",
    type: field.type as IrType & { kind: "func" },
    loc,
  };
}

/** The `it.next()` step of a class iterator: an ordinary (possibly
 * virtual) method call, or the call of `next`, the object-literal
 * iterator's `next` that classIteratorNextRead read when it opened. */
export function classIteratorNextCall(
  lowerer: Lowerer,
  cit: ClassIteratorInfo,
  itRef: IrExpr,
  next: IrExpr | null,
  loc: SrcLoc,
): IrExpr {
  if (next === null || next.type.kind !== "func")
    return classIteratorMethodCall(lowerer, cit, "next", itRef, loc);
  return { kind: "callValue", callee: next, args: [], type: next.type.ret, loc };
}

/** `it.next()` or `it.return()` of a class iterator: a (possibly virtual)
 * method call of an iterator class, or the call of an object-literal
 * iterator's function field. */
export function classIteratorMethodCall(
  lowerer: Lowerer,
  cit: ClassIteratorInfo,
  method: "next" | "return",
  itRef: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const iterT = cit.iterT;
  if (iterT.kind === "object") {
    const ret =
      method === "next"
        ? cit.resultT
        : findMethodOn(lowerer, lowerer.classes.get(iterT.className)!, "return")!.sig.ret;
    return accessorCall(lowerer, iterT.className, method, itRef, [], ret, loc);
  }
  const field = lowerer.shapes.get(iterT.shapeId)!.fields.find((f) => f.name === method)!;
  const fnT = field.type as IrType & { kind: "func" };
  return {
    kind: "callValue",
    callee: {
      kind: "recordGet",
      obj: itRef,
      shapeId: iterT.shapeId,
      field: method,
      type: fnT,
      loc,
    },
    args: [],
    type: fnT.ret,
    loc,
  };
}

/** `recv[Symbol.iterator]()` as an ordinary method call. */
export function classIteratorOpenCall(
  lowerer: Lowerer,
  cit: ClassIteratorInfo,
  recv: IrExpr,
  loc: SrcLoc,
): IrExpr {
  return accessorCall(lowerer, cit.className, "sym:iterator", recv, [], cit.iterT, loc);
}

/** `[...new C]` / `f(...new C)` over a CLASS ITERABLE: the eager drain —
 * an interned `%iter.drain.<n>(recv)` lifted function running the
 * whole protocol into a fresh element array (a doneless iterator loops
 * forever, exactly Node's spread of an infinite iterator). `elemT`
 * (default: the iterator's own value type) is the DESTINATION element —
 * a spread into a union-element literal (`[...numbers, ...symbols]` as
 * `(number | symbol)[]`) pushes each value wrapped into its arm. Null
 * when the value isn't a recognized class iterable or the element
 * doesn't coerce — spread fences stay. */
export function classIteratorDrainCall(
  lowerer: Lowerer,
  src: IrExpr,
  loc: SrcLoc,
  elemT?: IrType,
): IrExpr | null {
  // A spread takes every value, so it never closes the iterator.
  const cit = classIteratorOf(lowerer, src.type, { records: true, close: true });
  if (!cit) return null;
  const outElem = elemT ?? cit.valueT;
  // Probe the element coercion purely: identical types, or an arm of a
  // union destination (the wrap coerceToExpected applies below).
  // A checked-dynamic value (`IteratorResult<T>`'s value is `T | any`)
  // converts to the destination element with a check.
  if (!typeEquals(outElem, cit.valueT) && cit.valueT.kind !== "dyn") {
    if (outElem.kind !== "union" || lowerer.armTag(outElem.unionId, cit.valueT) < 0) return null;
  }
  const outT = arrayOf(outElem);
  const key = `${cit.className}:${typeKey(outElem)}`;
  let name = lowerer.iterDrainHelpers.get(key);
  if (!name) {
    name = keyedHelperName(lowerer, "%iter.drain", key);
    lowerer.iterDrainHelpers.set(key, name);
    const recvT: IrType = { kind: "object", className: cit.className };
    const recvRef: IrExpr = { kind: "varRef", localId: "r.0", type: recvT, loc };
    const itRef: IrExpr = { kind: "varRef", localId: "it.0", type: cit.iterT, loc };
    const nextRead = classIteratorNextRead(lowerer, cit, itRef, loc);
    const nextRef: IrExpr | null = nextRead ? varRef("next.0", nextRead.type, loc) : null;
    const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: outT, loc };
    const resRef: IrExpr = { kind: "varRef", localId: "res.0", type: cit.resultT, loc };
    const valueRead: IrExpr = {
      kind: "recordGet",
      obj: resRef,
      shapeId: cit.resultT.shapeId,
      field: "value",
      type: cit.valueT,
      loc,
    };
    const loop: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "res.0",
        init: classIteratorNextCall(lowerer, cit, itRef, nextRef, loc),
        loc,
      },
      ...(cit.hasDone
        ? [
            {
              kind: "if",
              cond: {
                kind: "recordGet",
                obj: resRef,
                shapeId: cit.resultT.shapeId,
                field: "done",
                type: BOOL,
                loc,
              },
              then: [{ kind: "return", value: outRef, loc }],
              else_: null,
              loc,
            } satisfies IrStmt,
          ]
        : []),
      {
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "push",
          receiver: outRef,
          args: [lowerer.coerceToExpected(valueRead, outElem)],
          type: F64,
          loc,
        },
        loc,
      },
    ];
    lowerer.liftedFns.push({
      name,
      params: [{ localId: "r.0", name: "r", type: recvT }],
      returnType: outT,
      locals: [
        { id: "r.0", name: "r", type: recvT, mutable: false },
        { id: "it.0", name: "it", type: cit.iterT, mutable: false },
        ...(nextRead ? [{ id: "next.0", name: "next", type: nextRead.type, mutable: false }] : []),
        { id: "out.0", name: "out", type: outT, mutable: false },
        { id: "res.0", name: "res", type: cit.resultT, mutable: true },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "out.0",
          init: { kind: "arrayLit", elems: [], type: outT, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: "it.0",
          init: classIteratorOpenCall(lowerer, cit, recvRef, loc),
          loc,
        },
        ...(nextRead
          ? [{ kind: "varDecl", localId: "next.0", init: nextRead, loc } satisfies IrStmt]
          : []),
        {
          kind: "while",
          cond: { kind: "boolLit", value: true, type: BOOL, loc },
          body: loop,
          loc,
        },
        // Doneless iterators never leave the loop; satisfies the
        // all-paths-return rule (the retag-helper convention).
        {
          kind: "throw",
          value: {
            kind: "strLit",
            value: "scriptc: internal error: iterator drain fell through",
            type: STRING,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [src], type: outT, loc };
}

/** The tail of a class iterable's protocol from an already-open ITERATOR
 * object (`var [a, ...rest] = new C` — the rest element drains whatever
 * next() still yields): the drain loop keyed by the iterator class. */
export function classIteratorRestDrainCall(
  lowerer: Lowerer,
  cit: ClassIteratorInfo,
  itVal: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const outT = arrayOf(cit.valueT);
  const key = `it:${cit.iterT.kind === "object" ? cit.iterT.className : typeKey(cit.iterT)}`;
  let name = lowerer.iterDrainHelpers.get(key);
  if (!name) {
    name = keyedHelperName(lowerer, "%iter.drain", key);
    lowerer.iterDrainHelpers.set(key, name);
    const itRef: IrExpr = { kind: "varRef", localId: "it.0", type: cit.iterT, loc };
    const outRef: IrExpr = { kind: "varRef", localId: "out.0", type: outT, loc };
    const resRef: IrExpr = { kind: "varRef", localId: "res.0", type: cit.resultT, loc };
    const loop: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "res.0",
        init: classIteratorNextCall(lowerer, cit, itRef, null, loc),
        loc,
      },
      ...(cit.hasDone
        ? [
            {
              kind: "if",
              cond: {
                kind: "recordGet",
                obj: resRef,
                shapeId: cit.resultT.shapeId,
                field: "done",
                type: BOOL,
                loc,
              },
              then: [{ kind: "return", value: outRef, loc }],
              else_: null,
              loc,
            } satisfies IrStmt,
          ]
        : []),
      {
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "push",
          receiver: outRef,
          args: [
            {
              kind: "recordGet",
              obj: resRef,
              shapeId: cit.resultT.shapeId,
              field: "value",
              type: cit.valueT,
              loc,
            },
          ],
          type: F64,
          loc,
        },
        loc,
      },
    ];
    lowerer.liftedFns.push({
      name,
      params: [{ localId: "it.0", name: "it", type: cit.iterT }],
      returnType: outT,
      locals: [
        { id: "it.0", name: "it", type: cit.iterT, mutable: false },
        { id: "out.0", name: "out", type: outT, mutable: false },
        { id: "res.0", name: "res", type: cit.resultT, mutable: true },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "out.0",
          init: { kind: "arrayLit", elems: [], type: outT, loc },
          loc,
        },
        { kind: "while", cond: { kind: "boolLit", value: true, type: BOOL, loc }, body: loop, loc },
        {
          kind: "throw",
          value: {
            kind: "strLit",
            value: "scriptc: internal error: iterator drain fell through",
            type: STRING,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [itVal], type: outT, loc };
}

/** One method or accessor body as its module function `%C.name`
 * (accessors are methods with property syntax: "get:x"/"set:x" entries —
 * see collectClassShape). */
export function lowerClassMethodMember(
  lowerer: Lowerer,
  info: ClassInfo,
  fnLike: ts.MethodDeclaration | ts.AccessorDeclaration | ts.FunctionExpression,
  mName?: string,
): IrFunction | null {
  if (info.localClass?.ready) {
    if (mName !== undefined)
      return info.localClass.bodies.get(`%${info.def.name}.${mName}`) ?? null;
    if (!ts.isMethodDeclaration(fnLike) && !ts.isGetAccessor(fnLike) && !ts.isSetAccessor(fnLike))
      return null;
    const member = classMemberNameOf(lowerer, fnLike.name);
    const name = ts.isMethodDeclaration(fnLike)
      ? member
      : `${ts.isGetAccessor(fnLike) ? "get" : "set"}:${member}`;
    return info.localClass.bodies.get(`%${info.def.name}.${name}`) ?? null;
  }
  return withInstanceBindings(lowerer, info, () =>
    lowerClassMethodMemberInner(lowerer, info, fnLike, mName),
  );
}

function lowerClassMethodMemberInner(
  lowerer: Lowerer,
  info: ClassInfo,
  fnLike: ts.MethodDeclaration | ts.AccessorDeclaration | ts.FunctionExpression,
  nameOverride?: string,
): IrFunction | null {
  const className = info.def.name;
  const thisType: IrType = { kind: "object", className };
  const blameNode: ts.Node = fnLike.name ?? fnLike;
  let memberName: string | null = nameOverride ?? null;
  if (memberName === null) {
    if (!ts.isMethodDeclaration(fnLike) && !ts.isGetAccessor(fnLike) && !ts.isSetAccessor(fnLike))
      return null;
    memberName = classMemberNameOf(lowerer, fnLike.name);
  }
  if (memberName === null) return null;
  const mName = ts.isGetAccessor(fnLike)
    ? `get:${memberName}`
    : ts.isSetAccessor(fnLike)
      ? `set:${memberName}`
      : memberName;
  const sig = info.methods.get(mName);
  if (!sig || !fnLike.body) return null;
  const entryFence = info.methodEntryFences?.get(mName);
  if (entryFence) {
    lowerer.runtimeFences.push(entryFence);
    return lowerer.deferToRuntimeFence(lowerer.diags.length, blameNode, {
      kind: "function",
      name: `%${className}.${mName}`,
      params: [
        { localId: "this.0", name: "this", type: thisType },
        ...sig.params.map((p, i) => ({ localId: `p.${i}`, name: `p${i}`, type: p.type })),
      ],
      returnType: sig.ret,
      fallback: entryFence,
      allowDiagSink: true,
    });
  }
  // An override converting its declared result into the inherited ABI:
  // the body lowers as `%C.m$own` under its declared result, and the slot
  // function forwards to it and converts what it returns.
  const adapter = info.returnAdapters?.get(mName);
  if (adapter) {
    const ownSig: ClassMethodSignature = { ...sig, params: adapter.params, ret: adapter.ret };
    if (adapter.async) ownSig.async = true;
    const own = lowerClassMethodBody(lowerer, info, fnLike, `%${className}.${mName}$own`, ownSig);
    if (!own) return null;
    lowerer.liftedFns.push(own);
    const loc = locOf(fnLike);
    const params: IrParam[] = [
      { localId: "this.0", name: "this", type: thisType },
      ...sig.params.map((p, i) => ({ localId: `p.${i}`, name: `p${i}`, type: p.type })),
    ];
    const fnCtx = newFnCtx(false, null, null, sig.ret);
    lowerer.fnStack.push(fnCtx);
    try {
      const call: IrExpr = {
        kind: "call",
        callee: own.name,
        // An override with fewer parameters than the slot takes the leading
        // arguments; the rest are dropped here.
        args: params.slice(0, adapter.params.length + 1).map((p, i): IrExpr => {
          const ref: IrExpr = { kind: "varRef", localId: p.localId, type: p.type, loc };
          // `this` passes through; each inherited argument converts into
          // the override's declared parameter (checked where it narrows).
          if (i === 0) return ref;
          // An argument the override declares narrower than the inherited
          // slot is checked into the declared type; every other one
          // converts as a value flowing into a slot does.
          const declared = fnLike.parameters.nodes[i - 1];
          return (
            narrowOverrideArgument(
              lowerer,
              blameNode,
              ref,
              adapter.params[i - 1]!.type,
              `${info.def.jsName ?? className.replace(/^%/, "")}.${mName}`,
              declared !== undefined && ts.isIdentifier(declared.name)
                ? declared.name.text
                : `#${i}`,
            ) ?? lowerer.coerceInto(blameNode, ref, adapter.params[i - 1]!.type)
          );
        }),
        type: adapter.ret,
        loc,
      };
      // The override declares more parameters than the inherited ABI
      // carries. The extra trailing ones are optional or defaulted, so the
      // slot passes the omitted value and the body's prologue applies the
      // default (or leaves them undefined), as Node does for a call that
      // stops at the inherited arity.
      for (const shape of adapter.params.slice(params.length - 1)) {
        const absent = omittedArgFor(lowerer, shape.type, loc);
        if (!absent)
          lowerer.unsupported(
            "SC1090",
            blameNode,
            "an override's extra trailing parameter has no omitted value",
          );
        call.args.push(absent);
      }
      // A void slot discards the override's result after running it. A
      // toString slot hands on what every ToString consumer of the result
      // makes of it (`String(err)`, templates): undefined reads
      // "undefined", as in Node. Other slots check the result into the
      // inherited type.
      const result = (): IrExpr =>
        mName === "toString" && sig.ret.kind === "string"
          ? call.type.kind === "dyn"
            ? { kind: "libCall", fn: "dyn.stringConstructor", args: [call], type: STRING, loc }
            : lowerer.ensureString(call, blameNode)
          : lowerer.coerceInto(blameNode, call, sig.ret);
      const body: IrStmt[] =
        sig.ret.kind === "void"
          ? [
              { kind: "exprStmt", expr: call, loc },
              { kind: "return", value: null, loc },
            ]
          : [{ kind: "return", value: result(), loc }];
      return {
        name: `%${className}.${mName}`,
        params,
        returnType: sig.ret,
        locals: [
          ...params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
          ...lowerer.ctx.locals,
        ],
        body,
        loc,
      };
    } finally {
      lowerer.fnStack.pop();
    }
  }
  return lowerClassMethodBody(lowerer, info, fnLike, `%${className}.${mName}`, sig);
}

function lowerClassMethodBody(
  lowerer: Lowerer,
  info: ClassInfo,
  fnLike: ts.MethodDeclaration | ts.AccessorDeclaration | ts.FunctionExpression,
  fnName: string,
  sig: ClassMethodSignature,
): IrFunction | null {
  const className = info.def.name;
  const thisType: IrType = { kind: "object", className };
  if (!fnLike.body) return null;
  const prevClass = lowerer.currentClass;
  lowerer.currentClass = info;
  // ASYNC methods: the module function is an async IrFunction — its
  // body returns the promise's INNER type (a `return v` fulfills with
  // v) and every call enters through the emitted fiber spawn wrapper
  // (callTargetC routes by fn.async; `this` rides as param 0 in the
  // spawn's argument pack). Dispatch is static by construction — the
  // override fence at collection keeps async methods out of vtables.
  const isAsync = sig.async === true;
  // GENERATOR methods: the module function returns the TReturn channel,
  // yields ride ctx.generator, and direct calls enter through the emitted
  // gen-spawn wrapper with `this` in the argument pack.
  const genCh = sig.gen !== undefined && sig.ret.kind === "generator" ? sig.gen : null;
  const bodyReturn =
    genCh !== null
      ? lowerer.genBodyReturnType(sig.ret)
      : isAsync && sig.ret.kind === "promise"
        ? sig.ret.inner
        : sig.ret;
  const fnCtx = newFnCtx(info.localClass !== undefined, null, null, bodyReturn);
  fnCtx.isAsync = isAsync;
  if (genCh !== null) fnCtx.generator = genCh;
  lowerer.fnStack.push(fnCtx);
  try {
    const thisLocal = lowerer.declareThis(thisType);
    const params: IrParam[] = [{ localId: thisLocal.id, name: "this", type: thisType }];
    // `this` is declared first, so method parameter DEFAULTS may use it
    // (JS allows this in method defaults; it is param 0 here).
    const declared = lowerer.declareParams(fnLike.parameters.nodes, sig.params);
    params.push(...declared.params);
    // A shorter JS override still implements every inherited ABI slot.
    // These tail parameters have no source binding or default prologue.
    for (const shape of sig.params.slice(declared.params.length)) {
      const name = shape.mode === "arguments" ? "%arguments" : "%ignored";
      const local = lowerer.declareHiddenLocal(name, shape.type);
      params.push({ localId: local.id, name, type: shape.type });
      if (shape.mode === "arguments") fnCtx.argumentsLocal = local;
    }
    // See lowerFunction: a generator binds its parameters at the CALL
    // (FunctionDeclarationInstantiation runs before GeneratorStart) exactly
    // when that is observable — a destructuring or rest pattern, a default
    // that evaluates anything, or a body that reads `arguments`.
    const bindsAtCall =
      genCh !== null && declared.prologue.length > 0 && generatorParamsBindAtCall(fnLike);
    const body = [
      ...declared.prologue,
      ...(bindsAtCall ? [{ kind: "genBindBarrier" as const, loc: locOf(fnLike) }] : []),
      ...lowerer.lowerStmts(fnLike.body.statements.nodes),
    ];
    appendImplicitUndefinedReturn(lowerer, body, bodyReturn, locOf(fnLike));
    const fn: IrFunction = {
      name: fnName,
      params,
      returnType: bodyReturn,
      locals: lowerer.ctx.locals,
      ...classCaptureParams(info, lowerer.ctx),
      body,
      loc: locOf(fnLike),
    };
    if (isAsync) fn.async = true;
    if (genCh !== null) fn.generator = bindsAtCall ? { ...genCh, bindAtCall: true } : genCh;
    // The method's own text is what a value of it prints
    // (function-source-text.ts).
    noteFunctionSourceNode(lowerer, fn, fnLike);
    return fn;
  } finally {
    lowerer.fnStack.pop();
    lowerer.currentClass = prevClass;
  }
}

/** One static method body as its module function `%C.static:m` — an
 * ordinary function with NO `this` param. `this` and `super` inside
 * name the RECEIVER class in JS (dynamic — `F.who()` sees F even when
 * who() is declared on E), which has no static story here: both are
 * named fences, with arrow functions transparent (they inherit the
 * method's `this`) and this-binding function forms opaque — the static-
 * block rule verbatim. */
export function lowerStaticMethod(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
): IrFunction | null {
  // A poison OUTSIDE the per-statement catches (the this/super fence, a
  // fenced parameter default, a binding of a destructured parameter): the
  // diagnostic is recorded. Localized failure's commit point degrades a
  // failing declaration slot and lowers the method again; otherwise the
  // method skips like a signature-blocked function (lowerFunction's rule)
  // instead of killing the whole analysis.
  return lowerer.lowerUnitDegrading(() => lowerStaticMethodAttempt(lowerer, info, name));
}

function lowerStaticMethodAttempt(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
): IrFunction | null {
  const entry = info.staticMethods?.get(name);
  if (!entry?.member.body) return null;
  const isAsync =
    entry.member.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
  const isGenerator = entry.member.asteriskToken !== undefined;
  if (isGenerator && (entry.ret.kind !== "generator" || (entry.ret.async === true) !== isAsync)) {
    lowerer.badType(entry.member.name, lowerer.typeOf(entry.member.name));
  }
  if (isAsync && !isGenerator && entry.ret.kind !== "promise") {
    lowerer.badType(entry.member.name, lowerer.typeOf(entry.member.name));
  }
  const genCh =
    isGenerator && entry.ret.kind === "generator" ? generatorMeta(lowerer, entry.ret) : null;
  const bodyReturn =
    genCh !== null
      ? lowerer.genBodyReturnType(entry.ret)
      : isAsync && entry.ret.kind === "promise"
        ? entry.ret.inner
        : entry.ret;
  const fnCtx = newFnCtx(false, null, null, bodyReturn);
  fnCtx.isAsync = isAsync;
  if (genCh !== null) fnCtx.generator = genCh;
  lowerer.fnStack.push(fnCtx);
  try {
    rejectStaticThis(
      lowerer,
      entry.member.body,
      (keyword) =>
        `'${keyword}' in static methods (it names the RECEIVER class — a dynamic value; reference the class by name instead)`,
    );
    const declared = lowerer.declareParams(entry.member.parameters.nodes, entry.params);
    if (entry.params.at(-1)?.mode === "arguments") {
      const local = lowerer.declareHiddenLocal("%arguments", DYN);
      declared.params.push({ localId: local.id, name: "%arguments", type: DYN });
      fnCtx.argumentsLocal = local;
    }
    // See lowerFunction: a generator binds its parameters at the CALL
    // exactly when that is observable.
    const bindsAtCall =
      genCh !== null && declared.prologue.length > 0 && generatorParamsBindAtCall(entry.member);
    const body = [
      ...declared.prologue,
      ...(bindsAtCall ? [{ kind: "genBindBarrier" as const, loc: locOf(entry.member) }] : []),
      ...lowerer.lowerStmts(entry.member.body.statements.nodes),
    ];
    appendImplicitUndefinedReturn(lowerer, body, bodyReturn, locOf(entry.member));
    const fn: IrFunction = {
      name: `%${info.def.name}.static:${name}`,
      params: declared.params,
      returnType: bodyReturn,
      locals: lowerer.ctx.locals,
      body,
      loc: locOf(entry.member),
    };
    if (isAsync) fn.async = true;
    if (genCh !== null) fn.generator = bindsAtCall ? { ...genCh, bindAtCall: true } : genCh;
    // What a static method value prints (function-source-text.ts).
    noteFunctionSourceNode(lowerer, fn, entry.member);
    return fn;
  } finally {
    lowerer.fnStack.pop();
  }
}

/** A synthesized throwing setter: a getter-only override shadows the
 * inherited pair (JS), so a base-typed write dispatches HERE and must
 * throw exactly like Node's TypeError — a real instance (a typed catch's
 * `e instanceof TypeError` matches), catchable, exit 1 uncaught (message
 * text is compiler-worded; stdout and exit code are the contract). */
export function throwingSetterFn(lowerer: Lowerer, info: ClassInfo, prop: string): IrFunction {
  const className = info.def.name;
  const thisType: IrType = { kind: "object", className };
  const sig = info.methods.get(`set:${prop}`)!;
  const loc = locOf(info.decl!);
  const locals: IrLocal[] = [
    { id: "this.0", name: "this", type: thisType, mutable: false },
    { id: "v.0", name: "v", type: sig.params[0]!.type, mutable: false },
  ];
  return {
    name: `%${className}.set:${prop}`,
    params: locals.map((l) => ({ localId: l.id, name: l.name, type: l.type })),
    returnType: VOID,
    locals,
    body: [
      {
        kind: "throw",
        value: {
          kind: "libCall",
          fn: "error.new",
          args: [
            {
              kind: "strLit",
              value: `Cannot set property ${prop} which has only a getter`,
              type: STRING,
              loc,
            },
          ],
          type: { kind: "object", className: "%TypeError" },
          loc,
        },
        loc,
      },
    ],
    loc,
  };
}

/** The declared type a refused checked-dynamic class field names in its
 * diagnostic (`'any'`, `'WeakMap<object, string>'`): `unknown` and
 * `object` fields store checked-dynamic values, so the refusal is about
 * whatever else the declaration spells. */
function dynFieldTypeSpelling(lowerer: Lowerer, node: ts.Node): string {
  return `'${lowerer.checker.typeToString(lowerer.typeOf(node))}'`;
}

/** The base a constructor chain actually CALLS into: generic FAMILIES are
 * never constructed (no `%<family>.constructor` exists), so an
 * instantiation's construction-relevant base is the family's own base —
 * null when the generic class extends nothing, exactly the source's
 * story (tsc forbids super() there). Ordinary classes answer their base
 * unchanged. */
function superBaseOf(info: ClassInfo): ClassInfo | null {
  const b = info.base;
  return b?.generic ? b.base : b;
}

/** The class's OWN field initializers as fieldSet statements (declaration
 * order) — a base constructor's prologue, a derived constructor's
 * super()-return continuation. */
export function fieldInitStmts(lowerer: Lowerer, info: ClassInfo, thisLocal: IrLocal): IrStmt[] {
  const out: IrStmt[] = [];
  const thisType: IrType = { kind: "object", className: info.def.name };
  for (const [index, f] of info.fieldOrder.entries()) {
    if (f.errorCause) {
      const loc = f.initializer ? locOf(f.initializer) : f.undefinedInitializer!;
      const value = f.initializer
        ? lowerer.lowerExprExpecting(f.initializer, DYN)
        : dynUndefinedExpr(loc);
      out.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "error.defineCause",
          args: [{ kind: "varRef", localId: thisLocal.id, type: thisType, loc }, value],
          type: VOID,
          loc,
        },
        loc,
      });
      continue;
    }
    if (f.undefinedInitializer) {
      const loc = f.undefinedInitializer;
      // The slot's own let-undefined spelling: the checked-dynamic undefined
      // for a dyn slot, the interned undefined arm for `T | undefined`.
      const value =
        f.type.kind === "dyn"
          ? dynUndefinedExpr(loc)
          : (lowerer.wrappedUndefined(f.type, loc) ?? dynUndefinedExpr(loc));
      out.push({
        kind: "fieldSet",
        obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc },
        className: info.def.name,
        field: f.name,
        value,
        define: true,
        loc,
      });
    }
    if (!f.initializer) continue;
    lowerer.countStatement(f.initializer, locOf(f.initializer).file);
    const diagsBefore = lowerer.diags.length;
    const sinkMark = lowerer.diagSinkMark();
    // `'k' in this` inside the initializer answers from the fields defined
    // SO FAR (Node defines each field as its own initializer finishes), so
    // the lowering needs this field's position in the order.
    const previousInitializer = lowerer.fieldInitializer;
    lowerer.fieldInitializer = { info, index, initializer: f.initializer };
    try {
      const value = lowerer.lowerExprExpecting(f.initializer, f.type);
      out.push({
        kind: "fieldSet",
        obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc: locOf(f.initializer) },
        className: info.def.name,
        field: f.name,
        value,
        define: true,
        loc: locOf(f.initializer),
      });
    } catch (e) {
      if (!(e instanceof PoisonError)) throw e;
      lowerer.countStatementFailed(f.initializer, locOf(f.initializer).file);
      if (isJsSourceFile(ts.getSourceFileOfNode(f.initializer))) {
        const fence =
          lowerer.diagSink === null
            ? lowerer.deferToRuntimeFence(diagsBefore, f.initializer, { kind: "statement" })
            : lowerer.capturedRuntimeFence(sinkMark, f.initializer);
        if (fence) out.push(fence);
      }
    } finally {
      lowerer.fieldInitializer = previousInitializer;
    }
  }
  return out;
}

/** A class's own field initializers and parameter-property assignments, in
 * the order its file is compiled for. ES2022 class fields run the
 * initializers first, so one that reads a parameter property sees
 * undefined. A project that compiles class fields in the constructor
 * (`target` below ES2022, or `useDefineForClassFields: false`) assigns the
 * parameter properties first, as tsc's output does. */
function ownFieldAndParamPropInitStmts(
  lowerer: Lowerer,
  info: ClassInfo,
  thisLocal: IrLocal,
): IrStmt[] {
  if (parameterPropertiesFirst(lowerer, info)) {
    const assigned = paramPropInitStmts(lowerer, info, thisLocal);
    return [...assigned, ...lowerer.fieldInitStmts(info, thisLocal)];
  }
  const initialized = lowerer.fieldInitStmts(info, thisLocal);
  return [...initialized, ...paramPropInitStmts(lowerer, info, thisLocal)];
}

/** Whether the class's file is compiled with class fields initialized in
 * the constructor, after its parameter properties
 * (LoadResult.parameterPropertiesFirst). */
export function parameterPropertiesFirst(lowerer: Lowerer, info: ClassInfo): boolean {
  const declaration = info.ctor ?? info.decl;
  return (
    lowerer.parameterPropertiesFirst !== null &&
    declaration !== null &&
    lowerer.parameterPropertiesFirst.has(ts.getSourceFileOfNode(declaration).fileName)
  );
}

/** PARAMETER-PROPERTY assignments (`this.x = x`, synthesized): run AFTER
 * the field initializers — Node's transform defines the fields at the
 * top of the class body (undefined until assigned) and injects the
 * assignments at the start of the constructor body, i.e. after super()
 * and after the (native) field initializers ran (probed: a field
 * initializer reading `this.x` sees undefined; the body sees the value).
 * Each assignment reads the parameter's BODY local (defaults already
 * applied by the declareParams prologue), whose type the collection made
 * the field's type — slot-exact by construction. */
function paramPropInitStmts(lowerer: Lowerer, info: ClassInfo, thisLocal: IrLocal): IrStmt[] {
  const out: IrStmt[] = [];
  const thisType: IrType = { kind: "object", className: info.def.name };
  for (const pp of info.paramProps ?? []) {
    const loc = locOf(pp.param);
    const local = ts.isIdentifier(pp.param.name) ? lowerer.resolveLocal(pp.param.name) : null;
    if (!local || !typeEquals(local.type, pp.type)) {
      // Defensive: collection derived the field type from the same
      // paramShape the ctor's declareParams bound — they cannot diverge.
      lowerer.unsupported("SC1090", pp.param, "this parameter property form");
    }
    out.push({
      kind: "fieldSet",
      obj: { kind: "varRef", localId: thisLocal.id, type: thisType, loc },
      className: info.def.name,
      field: pp.name,
      value: { kind: "varRef", localId: local!.id, type: local!.type, loc },
      loc,
    });
  }
  return out;
}

/** Whether a super() call's value is discarded by its statement: the call
 * is the expression statement itself, or an operand of a comma chain that
 * is (`super(m, o), this.code = c;`, as minifiers join statements). The
 * statement lowering runs each comma operand as its own statement in
 * source order, so the chain lowers exactly like `super(m, o); this.code =
 * c;`. Parentheses are transparent to both. */
function superCallInStatementPosition(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  for (;;) {
    const parent = node.parent;
    if (ts.isExpressionStatement(parent)) return true;
    if (ts.isIfStatement(parent)) {
      const lead = superConditionLead(parent.expression);
      return lead !== null && call.pos >= lead.left.pos && call.end <= lead.left.end;
    }
    const comma =
      ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.CommaToken;
    if (!comma && !ts.isParenthesizedExpression(parent)) return false;
    node = parent;
  }
}

/** The comma chain of an `if` condition whose leading operands hold a
 * super() call (`if (super(), r === 0) throw ...`, as minifiers join a
 * super statement with the next test), or null. The if statement runs the
 * chain's left operand as a statement first and tests its right operand,
 * which is what the comma evaluates. */
export function superConditionLead(cond: ts.Expression): ts.BinaryExpression | null {
  let expr = cond;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.CommaToken)
    return null;
  const holdsSuperCall = (operand: ts.Expression): boolean => {
    let e = operand;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isCallExpression(e)) return e.expression.kind === ts.SyntaxKind.SuperKeyword;
    return (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      (holdsSuperCall(e.left) || holdsSuperCall(e.right))
    );
  };
  return holdsSuperCall(expr.left) ? expr : null;
}

/** Super statements initialize the base and then the derived fields on
 * whichever control-flow path executes. Repeated calls are explicitly
 * refused until native layouts can allocate a second receiver. */
export function lowerDerivedCtorBody(
  lowerer: Lowerer,
  info: ClassInfo,
  thisLocal: IrLocal,
  forward?: IrExpr[],
): IrStmt[] {
  let superSeen = false;
  const initialized = lowerer.declareHiddenLocal("%superInitialized", BOOL);
  initialized.mutable = true;
  const context = lowerer.ctx;
  const previous = context.superCall;
  const previousInitialized = context.superInitialized;
  context.superInitialized = initialized;
  context.superCall = (superCall) => {
    if (!superCallInStatementPosition(superCall))
      lowerer.unsupported("SC1090", superCall, "super() in an expression position");
    superSeen = true;
    const loc = locOf(superCall);
    const statements: IrStmt[] = [
      {
        kind: "if",
        cond: { kind: "varRef", localId: initialized.id, type: BOOL, loc },
        then: [
          {
            kind: "exprStmt",
            expr: nodeThrowExpr(
              0,
              "SC2020",
              "repeated super() calls require a fresh receiver and are not supported yet",
              DYN,
              loc,
            ),
            loc,
          },
        ],
        else_: null,
        loc,
      },
    ];
    if (info.extendsArray) {
      statements.push(...lowerArraySuperCall(lowerer, info, thisLocal, superCall));
    } else if (info.callableBase || info.extendsDate) {
      if (superCall.arguments.nodes.some(ts.isSpreadElement))
        lowerer.unsupported(
          "SC1090",
          superCall,
          info.extendsDate
            ? "spreading super arguments into the Date constructor"
            : "spreading explicit super arguments into an ordinary constructor",
        );
      const pack: IrExpr = {
        kind: "dynArrLit",
        elems: superCall.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
        type: DYN,
        loc,
      };
      statements.push(lowerer.superCallStmt(info, thisLocal, [pack], loc));
    } else {
      const base = superBaseOf(info)!;
      if (base.builtinEmitter && superCall.arguments.nodes.length > 0)
        lowerer.unsupported(
          "SC1090",
          superCall,
          "EventEmitter constructor options ('captureRejections')",
        );
      if (base.builtinStream) {
        statements.push(
          ...lowerStreamSuperCall(
            lowerer,
            info,
            base,
            superCall.arguments.nodes,
            thisLocal,
            loc,
            superCall,
          ),
        );
      } else {
        const surplusSpread =
          forward === undefined &&
          !base.builtinError &&
          !base.builtinEmitter &&
          base.ctorParams.length === 0 &&
          superCall.arguments.nodes.some(ts.isSpreadElement);
        if (surplusSpread) {
          const evaluated = lowerer.completeArgs(
            superCall.arguments.nodes,
            [{ mode: "dynRest", type: DYN }],
            loc,
            superCall,
          );
          for (const value of evaluated) statements.push({ kind: "exprStmt", expr: value, loc });
        }
        const surplus =
          forward === undefined &&
          !base.builtinError &&
          !base.builtinEmitter &&
          !base.ctorParams.some((param) => param.mode === "rest" || param.mode === "dynRest") &&
          !superCall.arguments.nodes.some(ts.isSpreadElement) &&
          superCall.arguments.nodes.length > base.ctorParams.length;
        let args = surplusSpread
          ? []
          : forward !== undefined
            ? forward
            : base.builtinError
              ? lowerer.errorConstructorArgs(superCall.arguments.nodes, loc, superCall)
              : base.builtinEmitter
                ? []
                : lowerer.completeArgs(
                    surplus
                      ? superCall.arguments.nodes.slice(0, base.ctorParams.length)
                      : superCall.arguments.nodes,
                    base.ctorParams,
                    loc,
                    superCall,
                  );
        if (surplus) {
          args = args.map((arg) => {
            const local = lowerer.declareHiddenLocal("%superArgument", arg.type);
            statements.push({ kind: "varDecl", localId: local.id, init: arg, loc });
            return { kind: "varRef", localId: local.id, type: arg.type, loc };
          });
          for (const argument of superCall.arguments.nodes.slice(base.ctorParams.length)) {
            statements.push({
              kind: "exprStmt",
              expr: lowerer.lowerExpr(argument),
              loc: locOf(argument),
            });
          }
        }
        statements.push(lowerer.superCallStmt(info, thisLocal, args, loc));
      }
    }
    statements.push({
      kind: "assign",
      localId: initialized.id,
      value: { kind: "boolLit", value: true, type: BOOL, loc },
      loc,
    });
    delete context.superInitialized;
    try {
      statements.push(...ownFieldAndParamPropInitStmts(lowerer, info, thisLocal));
    } finally {
      context.superInitialized = initialized;
    }
    const result: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
    return {
      kind: "seqExpr",
      stmts: statements.map((statement) =>
        statement.kind === "runtimeFence"
          ? {
              kind: "exprStmt",
              expr: nodeThrowExpr(0, statement.code, statement.message, DYN, statement.loc),
              loc: statement.loc,
            }
          : statement,
      ),
      result,
      type: result.type,
      loc,
    };
  };
  try {
    const result = lowerer.lowerStmts(info.ctor!.body!.statements.nodes);
    result.push({
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: { kind: "varRef", localId: initialized.id, type: BOOL, loc: locOf(info.ctor!) },
        type: BOOL,
        loc: locOf(info.ctor!),
      },
      then: [
        {
          kind: "exprStmt",
          expr: nodeThrowExpr(
            5,
            "",
            "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
            DYN,
            locOf(info.ctor!),
          ),
          loc: locOf(info.ctor!),
        },
      ],
      else_: null,
      loc: locOf(info.ctor!),
    });
    if (!superSeen)
      lowerer.pushDiag(
        unsupportedDiag(
          "SC1090",
          locOf(info.ctor!),
          "derived constructors without a lowered super() call",
        ),
      );
    return [
      {
        kind: "varDecl",
        localId: initialized.id,
        init: { kind: "boolLit", value: false, type: BOOL, loc: locOf(info.ctor!) },
        loc: locOf(info.ctor!),
      },
      ...result,
    ];
  } finally {
    if (previous) context.superCall = previous;
    else delete context.superCall;
    if (previousInitialized) context.superInitialized = previousInitialized;
    else delete context.superInitialized;
  }
}

/** `super(args)` → direct call of the base constructor with the SAME
 * `this` (upcast; retained by the varRef read — the callee owns and
 * releases its param per the universal convention). */
export function superCallStmt(
  lowerer: Lowerer,
  info: ClassInfo,
  thisLocal: IrLocal,
  args: IrExpr[],
  loc: SrcLoc,
): IrStmt {
  const thisRef: IrExpr = {
    kind: "varRef",
    localId: thisLocal.id,
    type: { kind: "object", className: info.def.name },
    loc,
  };
  if (info.extendsDate) return dateSuperCall(thisRef, info, args[0]!, loc);
  if (info.extendsArray) return arraySuperCall(info, thisRef, args[0]!, loc);
  // super() into %Iterator%: NewTarget is the subclass, so the abstract
  // constructor only creates the receiver the derived constructor made.
  if (info.callableBase?.iterator) return { kind: "exprStmt", expr: args[0]!, loc };
  if (info.callableBase)
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.classSuper",
        args: [
          info.localClass
            ? {
                kind: "libCall",
                fn: "dyn.getPrototype",
                args: [
                  {
                    kind: "dynFrom",
                    value: {
                      kind: "fieldGet",
                      obj: thisRef,
                      className: info.def.name,
                      field: `%classEnvironment:${info.def.name}`,
                      type: { kind: "classval", className: info.def.name },
                      loc,
                    },
                    type: DYN,
                    loc,
                  },
                ],
                type: DYN,
                loc,
              }
            : { kind: "varRef", localId: info.callableBase.constructorId, type: DYN, loc },
          lowerer.coerceToExpected(thisRef, DYN),
          args[0]!,
        ],
        type: VOID,
        loc,
      },
      loc,
    };
  // A callable base has no class info, so the base is read after that case.
  const base = superBaseOf(info)!;
  if (base.builtinError) {
    // super(message) into the runtime-provided Error constructor: stamps
    // name/message on the (already-allocated) object. Receiver + message
    // are BORROWED by the libCall — no ownership transfer, unlike the
    // call form below. A native string message, or none, takes the typed
    // constructor; a ctor-less chain's forwarded pair stays checked-dynamic.
    const typed = typedErrorConstructorArgs(args);
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: typed ? "error.ctor" : "error.ctorOptions",
        args: [lowerer.upcastTo(thisRef, base.def.name), ...(typed ?? args)],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  if (base.builtinEmitter) {
    // super() into the runtime-provided EventEmitter: the emitted
    // allocation already initialized the prefix (registry NULL, display
    // name stamped), so the call is a placeholder site. Receiver
    // borrowed, like error.ctor.
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "emitter.ctor",
        args: [lowerer.upcastTo(thisRef, base.def.name)],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  if (base.builtinEventTarget) return eventTargetSuperCall(lowerer, base, thisRef, args, loc);
  if (base.builtinStream) {
    // The SYNTHESIZED constructor of a ctor-less stream subclass:
    // super() with default options (underscore methods still bind; a
    // construction passing options requires a declared constructor —
    // lowerNew fences that). Zero options ⇒ the init stmt, then the
    // class's _writev/_construct follow-ups.
    const stmts = lowerStreamSuperCall(
      lowerer,
      info,
      base,
      [],
      thisLocal,
      loc,
      info.decl ?? info.ctor!,
    );
    return stmts.length === 1 ? stmts[0]! : { kind: "block", body: stmts, loc };
  }
  lowerer.noteSuperConstructorEdge(`%${base.def.name}.constructor`);
  const call: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: `%${base.def.name}.constructor`,
      args: [lowerer.upcastTo(thisRef, base.def.name), ...args],
      type: VOID,
      loc,
    },
    loc,
  };
  return superIntoResultSlot(
    lowerer,
    base,
    info,
    call,
    lowerer.upcastTo({ ...thisRef }, base.def.name),
    info.ctor ?? info.decl!,
    thisLocal.mutable ? thisLocal : null,
  );
}

/** Whether class `info` declares instance method `name` with a `this`
 * return type: `super.m(...)` then answers the receiver itself, typed as
 * the lexical class's `this` rather than the declaring base class. */
function methodDeclaresThisReturn(info: ClassInfo, name: string): boolean {
  if (!info.decl) return false;
  let found = false;
  for (const member of info.decl.members.nodes) {
    if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
    if (member.name.text !== name) continue;
    // Every overload (and the implementation) must answer `this`; a
    // numeric or other overload must keep its own result type.
    if (member.type === undefined || !ts.isThisTypeNode(member.type)) return false;
    found = true;
  }
  return found;
}

/** `super.method(args)`: the base chain's implementation, called
 * DIRECTLY over this method's own `this` (upcast to the declarer) —
 * super dispatch is static in JS too, never through the dynamic class. */
export function lowerSuperMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  member?: { name: string; node: ts.Node },
): IrExpr {
  const memberName =
    member?.name ?? (ts.isPropertyAccessExpression(access) ? access.name.text : "");
  const memberNode = member?.node ?? (ts.isPropertyAccessExpression(access) ? access.name : access);
  const cls = lowerer.currentClass;
  // `super.toISOString()` in a class declared `extends Date`.
  if (cls?.extendsDate && !cls.base) {
    const thisL = lowerer.resolveThis();
    if (!thisL) lowerer.unsupported("SC1080", access);
    const thisRef: IrExpr = {
      kind: "varRef",
      localId: thisL.id,
      type: thisL.type,
      loc: locOf(call),
    };
    const date = lowerDateSuperMethodCall(lowerer, call, memberName, cls, thisRef);
    if (date) return date;
    lowerer.unsupported(
      "SC1090",
      access,
      `'super.${memberName}' (Date.prototype does not declare it)`,
    );
  }
  // `super.splice(...)` in a class declared `extends Array`: the
  // Array.prototype method over this instance as an array. `super`
  // dispatches above the class, so its own overrides never answer.
  if (cls?.extendsArray && ts.isPropertyAccessExpression(access)) {
    const thisL = lowerer.resolveThis();
    if (!thisL) lowerer.unsupported("SC1080", access);
    const arraySuper = lowerer.lowerArraySuperMethodCall(call, access, thisL);
    if (arraySuper !== null) return arraySuper;
  }
  if (!cls?.base) {
    // tsc rejects super outside derived-class bodies first; defensive.
    lowerer.unsupported("SC1090", access, "'super' outside a derived class");
  }
  // An emit-override SPECIALIZATION body's forward — `super.emit(event,
  // ...args)` — carries no literal event name; the specialization's own
  // context answers it (matched before any lookup: neither identifier
  // resolves through the ordinary lowering).
  const forward = emitSpecSuperForward(lowerer, call, memberName);
  if (forward) return forward;
  const found = lowerer.findMethodOn(cls.base, memberName);
  if (found) checkRefusedMemberUse(lowerer, found.declarer, memberName, memberNode);
  if (!found) {
    // `super.m(...)` of a GENERIC method: super dispatch is static in JS
    // too, so the base chain's declaration answers unconditionally — the
    // ordinary instantiation route over this method's own `this`.
    const gfound = findGenericMethodOn(lowerer, cls.base, memberName);
    if (gfound) {
      const thisL = lowerer.resolveThis();
      if (!thisL) lowerer.unsupported("SC1080", access);
      const instance = genericCallInstance(lowerer, call, gfound.info);
      const loc = locOf(call);
      const thisRef: IrExpr = { kind: "varRef", localId: thisL.id, type: thisL.type, loc };
      const args = lowerer.completeArgs(call.arguments.nodes, instance.params, loc, call);
      return {
        kind: "call",
        callee: instance.name,
        args: [lowerer.upcastTo(thisRef, gfound.declarer.def.name), ...args],
        type: instance.returnType,
        loc,
      };
    }
    // The runtime-provided emitter surface through `super` —
    // `super.emit('x', v)`, `super.on(...)`: Node's prototype-chain rule
    // is STATIC dispatch above the lexical class, which the emitter
    // spoke lowers with this method's own `this` as the receiver (an
    // emit override at-or-below `cls` never answers; the nearest one
    // strictly above does).
    if (EMITTER_API_MEMBERS.has(memberName) && emitterRooted(lowerer, cls.base)) {
      const viaEmitter = lowerEmitterSuperCall(lowerer, call, access, cls, memberName);
      if (viaEmitter) return viaEmitter;
    }
    // `super.dispatchEvent(e)`, `super.preventDefault()`: the inherited
    // runtime members over this method's own `this` (subclasses cannot
    // override them, so the static answer is the runtime's).
    if (dateRootOf(cls.base) && isDatePrototypeMethod(memberName)) {
      const thisL = lowerer.resolveThis();
      if (!thisL) lowerer.unsupported("SC1080", access);
      const thisRef: IrExpr = {
        kind: "varRef",
        localId: thisL.id,
        type: thisL.type,
        loc: locOf(call),
      };
      return lowerDateSuperMethodCall(lowerer, call, memberName, cls.base, thisRef)!;
    }
    if (eventTargetApiMethod(cls.base, memberName)) {
      const thisL = lowerer.resolveThis();
      if (!thisL) lowerer.unsupported("SC1080", access);
      const thisRef: IrExpr = {
        kind: "varRef",
        localId: thisL.id,
        type: thisL.type,
        loc: locOf(call),
      };
      return lowerEventTargetMethodCall(lowerer, call, access, cls.base, thisRef, memberName);
    }
    lowerer.unsupported("SC1090", access, `'super.${memberName}' (no base class declares it)`);
  }
  // tsc rejects super-access of abstract members (TS2513); defensive —
  // no function exists behind an abstract declaration.
  if (found.sig.abstract === true) {
    lowerer.unsupported("SC1090", access, `'super.${memberName}' of an abstract method`);
  }
  const thisLocal = lowerer.resolveThis();
  if (!thisLocal) lowerer.unsupported("SC1080", access);
  const loc = locOf(call);
  const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
  // A method whose `this` is the call-site receiver (a JavaScript class's
  // receiver-independent method value, reflectedClassMethodValue) looks the
  // method up on the base class's complete prototype, as `super` reads
  // [[HomeObject]].[[Prototype]], and calls it with that receiver.
  const dynamicThis = thisRef.type.kind === "dyn";
  // While no code reads a prototype method by name (which could replace it),
  // that method is the declaring class's own: its receiver-independent value
  // is called directly. Reflecting the base's whole prototype instead would
  // put its members on the prototype chain of every subclass instance's
  // property bag, ahead of the subclasses' own compiled overrides.
  const declared =
    dynamicThis && !lowerer.prototypeMethodAccesses.has(memberName)
      ? reflectedClassMethodValue(lowerer, found.declarer, memberName)
      : null;
  if (dynamicThis || lowerer.prototypeMethodAccesses.has(memberName)) {
    const prototype = declared
      ? null
      : dynamicThis && cls.base.decl
        ? reflectClassPrototype(lowerer, cls.base, loc, classValueRef(lowerer, cls.base, access))
        : classPrototypeData(lowerer, cls.base, loc);
    if (declared || prototype) {
      const callee: IrExpr = declared
        ? lowerer.coerceToExpected(declared, DYN)
        : {
            kind: "dynKeyGet",
            value: prototype!,
            key: { kind: "strLit", value: memberName, type: STRING, loc },
            type: DYN,
            loc,
          };
      // Spread arguments are spread into the dynamic call, as in a dynamic method call.
      const spreads: { arg: number; what: string }[] = [];
      const args = call.arguments.nodes.map((arg, index) => {
        if (!ts.isSpreadElement(arg)) return lowerer.lowerExprExpecting(arg, DYN);
        const spelling = ts.getTextOfNode(arg.expression);
        spreads.push({ arg: index, what: spelling });
        return checkedIterableSpread(lowerer, lowerer.lowerExpr(arg.expression), spelling, loc);
      });
      const value: IrExpr = {
        kind: "dynCall",
        callee,
        receiver: lowerer.coerceToExpected(thisRef, DYN),
        calleeName: ts.getTextOfNode(access),
        args,
        ...(spreads.length > 0 ? { spreads } : {}),
        type: DYN,
        loc,
      };
      return found.sig.ret.kind === "void" ? value : lowerer.coerceToExpected(value, found.sig.ret);
    }
  }
  if (found.declarer.builtinError) {
    return {
      kind: "libCall",
      fn: "error.toString",
      args: [lowerer.upcastTo(thisRef, "%Error")],
      type: STRING,
      loc,
    };
  }
  lowerer.noteEdge(`%${found.declarer.def.name}.${memberName}`);
  // `super.m(...)` dispatches statically above the lexical class, so an
  // adapted override answers with its own body: that is the only entry that
  // carries a parameter past the inherited slot arity, and the entry whose
  // parameter list is the one the call was checked against when the
  // override declares fewer parameters than the slot.
  const superAdapted = found.declarer.returnAdapters?.get(memberName);
  if (superAdapted && superAdapted.params.length !== found.sig.params.length) {
    const ownArgs = lowerer.completeArgs(call.arguments.nodes, superAdapted.params, loc, call);
    return {
      kind: "call",
      callee: `%${found.declarer.def.name}.${memberName}$own`,
      args: [lowerer.upcastTo(thisRef, found.declarer.def.name), ...ownArgs],
      type: superAdapted.ret,
      loc,
    };
  }
  const args = lowerer.completeArgs(call.arguments.nodes, found.sig.params, loc, call);
  // A method declared to return `this` answers the receiver, whose static
  // type here is the lexical class's `this`, not the declaring base class.
  const returnsThis =
    thisRef.type.kind === "object" && methodDeclaresThisReturn(found.declarer, memberName);
  const result: IrExpr = {
    kind: "call",
    callee: `%${found.declarer.def.name}.${memberName}`,
    args: [lowerer.upcastTo(thisRef, found.declarer.def.name), ...args],
    type: found.sig.ret,
    loc,
  };
  return returnsThis ? { kind: "downcast", value: result, type: thisRef.type, loc } : result;
}

/** A static element key — a string literal, a numeric literal or a
 * no-substitution template: its ToPropertyKey is the source text, so
 * `super["m"](...)` is the construct `super.m(...)`. */
function literalElementName(expr: ts.Node): string | null {
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return String(Number(expr.text));
  return null;
}

/** `super[key](args)`: the member named by a computed key, read from
 * [[HomeObject]].[[Prototype]] — the base class's prototype — and called
 * with this method's own `this`. A literal key on a statically typed
 * receiver is exactly `super.name(...)` and keeps that lowering (parameter
 * types, generics, adapted overrides). A key computed at run time, or any
 * key in a JavaScript class's method, reflects the base prototype and
 * dispatches by key, so a member installed on the prototype later answers
 * just as it does in Node. */
export function lowerSuperComputedMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.ElementAccessExpression,
): IrExpr {
  const literal = literalElementName(access.argumentExpression);
  // A static member's `super` names the base CLASS, so a literal key takes
  // the static method lowering; a key computed at run time stays out (the
  // class value's reflection belongs to the class-values surface).
  if (literal !== null) {
    const viaStatic = lowerStaticSuperCall(lowerer, call, access, literal);
    if (viaStatic) return viaStatic;
  } else if (staticSuperContext(lowerer, access))
    lowerer.unsupported("SC1090", access, "computed 'super' access in a static member");
  const cls = lowerer.currentClass;
  if (!cls?.base) {
    // tsc rejects super outside derived-class bodies first; defensive.
    lowerer.unsupported("SC1090", access, "'super' outside a derived class");
  }
  const thisLocal = lowerer.resolveThis();
  if (!thisLocal) lowerer.unsupported("SC1080", access);
  const loc = locOf(call);
  const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
  const dynamicThis = thisRef.type.kind === "dyn";
  // A TypeScript class's literal key is the `super.name(...)` construct. A
  // JavaSCRIPT class keeps JS's own rule: super reads [[HomeObject]]'s
  // prototype at run time, so a member installed (or absent) there answers
  // or throws as it does in Node.
  const jsClass = cls.decl !== null && isJsSourceFile(cls.decl.getSourceFile());
  if (literal !== null && !dynamicThis && !jsClass)
    return lowerSuperMethodCall(lowerer, call, access, {
      name: literal,
      node: access.argumentExpression,
    });
  // The base prototype view, populated with its declared methods. A
  // function-local class reaches its environment through its class value,
  // which the base's own declared name reads (a class expression may have
  // no name to read).
  let prototype: IrExpr | null;
  if (cls.base.localClass) {
    const decl = cls.base.decl;
    const name =
      decl && (ts.isClassDeclaration(decl) || ts.isClassExpression(decl)) ? decl.name : undefined;
    if (!name)
      lowerer.unsupported(
        "SC1090",
        access,
        "computed 'super' access on a function-local base class",
      );
    prototype = classPrototypeData(lowerer, cls.base, loc, classValueRef(lowerer, cls.base, name));
  } else {
    prototype = reflectClassPrototype(lowerer, cls.base, loc, thisRef);
  }
  if (!prototype)
    lowerer.unsupported("SC1090", access, "computed 'super' access on this base class");
  // The key is evaluated before the arguments, as the spec's super property
  // reference does; the base lookup itself has no side effects.
  // A computed key crosses as checked-dynamic: ToPropertyKey converts
  // numbers through their string spelling and keeps a symbol a symbol,
  // exactly as `obj[key]` reads.
  const key =
    literal !== null
      ? ({ kind: "strLit", value: literal, type: STRING, loc } as IrExpr)
      : lowerer.lowerExprExpecting(access.argumentExpression, DYN);
  const callee: IrExpr = { kind: "dynKeyGet", value: prototype, key, type: DYN, loc };
  const spreads: { arg: number; what: string }[] = [];
  const args = call.arguments.nodes.map((arg, index) => {
    if (!ts.isSpreadElement(arg)) return lowerer.lowerExprExpecting(arg, DYN);
    const spelling = ts.getTextOfNode(arg.expression);
    spreads.push({ arg: index, what: spelling });
    return checkedIterableSpread(lowerer, lowerer.lowerExpr(arg.expression), spelling, loc);
  });
  // V8 names a super member callee `(intermediate value)`: a string key
  // prints as a dot name, any other key in its brackets.
  const keyText = ts.getTextOfNode(access.argumentExpression);
  const calleeName =
    literal !== null ? `(intermediate value).${literal}` : `(intermediate value)[${keyText}]`;
  const value: IrExpr = {
    kind: "dynCall",
    callee,
    receiver: lowerer.coerceToExpected(thisRef, DYN),
    calleeName,
    args,
    ...(spreads.length > 0 ? { spreads } : {}),
    type: DYN,
    loc,
  };
  const expectedType = lowerer.mapTypeOf(lowerer.typeOf(call));
  return expectedType === null || expectedType.kind === "void"
    ? value
    : lowerer.coerceToExpected(value, expectedType);
}

/** The `this` reference for super accessor reads/writes, with the shared
 * validity checks (derived-class body, resolvable this). */
export function superThisRef(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): { thisRef: IrExpr; base: ClassInfo } {
  const cls = lowerer.currentClass;
  if (!cls?.base) {
    lowerer.unsupported("SC1090", access, "'super' outside a derived class");
  }
  const thisLocal = lowerer.resolveThis();
  if (!thisLocal) lowerer.unsupported("SC1080", access);
  const loc = locOf(access);
  return {
    thisRef: { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc },
    base: cls.base,
  };
}

/** `super.x` read: a DIRECT call of the base chain's getter over this
 * method's own `this` (upcast to the declarer) — like super.method(),
 * never through the vtable. */
export function lowerSuperAccessorRead(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrExpr {
  const { thisRef, base } = lowerer.superThisRef(access);
  const name = access.name.text;
  const found = lowerer.findMethodOn(base, `get:${name}`);
  if (!found) {
    lowerer.unsupported(
      "SC1090",
      access,
      lowerer.findMethodOn(base, name)
        ? `bound method references through 'super' (call 'super.${name}(...)' directly)`
        : `'super.${name}' (only base-class methods and getter properties are readable through 'super')`,
    );
  }
  // tsc rejects super-access of abstract members (TS2513); defensive.
  if (found.sig.abstract === true) {
    lowerer.unsupported("SC1090", access, `'super.${name}' of an abstract accessor`);
  }
  checkRefusedMemberUse(lowerer, found.declarer, `get:${name}`, access.name);
  lowerer.noteEdge(`%${found.declarer.def.name}.get:${name}`);
  // A decorated accessor's replacement lives on the base's REFLECTED
  // prototype, which is what instance reads dispatch through; `super.x`
  // must see the same accessor (a security wrapper installed by a
  // decorator cannot be bypassed through super).
  if (
    lowerer.prototypeMethodAccesses.has(name) &&
    prototypeViewable(found.declarer) &&
    found.declarer.decl !== null
  ) {
    const view = reflectClassPrototype(
      lowerer,
      found.declarer,
      locOf(access),
      classValueRef(lowerer, found.declarer, found.declarer.decl),
    );
    if (view !== null) {
      const read: IrExpr = {
        kind: "libCall",
        fn: "dyn.reflectGet",
        args: [
          lowerer.coerceToExpected(view, DYN),
          lowerer.coerceToExpected(
            { kind: "strLit", value: name, type: STRING, loc: locOf(access) },
            DYN,
          ),
          lowerer.coerceToExpected(thisRef, DYN),
        ],
        type: DYN,
        loc: locOf(access),
      };
      return lowerer.coerceToExpected(read, found.sig.ret);
    }
  }
  return {
    kind: "call",
    callee: `%${found.declarer.def.name}.get:${name}`,
    args: [lowerer.upcastTo(thisRef, found.declarer.def.name)],
    type: found.sig.ret,
    loc: locOf(access),
  };
}

/** `super.x = v`: a DIRECT call of the base chain's setter (same
 * static-dispatch rule as every super member access). */
export function lowerSuperAccessorWrite(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  rhs: ts.Expression,
  loc: SrcLoc,
): IrStmt {
  const { thisRef, base } = lowerer.superThisRef(access);
  const name = access.name.text;
  const found = lowerer.findMethodOn(base, `set:${name}`);
  if (!found) {
    lowerer.unsupported(
      "SC1090",
      access,
      `assignment to 'super.${name}' (no base class declares a setter for it)`,
    );
  }
  // tsc rejects super-access of abstract members (TS2513); defensive.
  if (found.sig.abstract === true) {
    lowerer.unsupported("SC1090", access, `assignment to 'super.${name}' of an abstract accessor`);
  }
  checkRefusedMemberUse(lowerer, found.declarer, `set:${name}`, access.name);
  lowerer.noteEdge(`%${found.declarer.def.name}.set:${name}`);
  const value = lowerer.lowerExprExpecting(rhs, found.sig.params[0]!.type);
  // Same rule as the read: a replaced setter on the base's reflected
  // prototype must receive `super.x = v`.
  if (
    lowerer.prototypeMethodAccesses.has(name) &&
    prototypeViewable(found.declarer) &&
    found.declarer.decl !== null
  ) {
    const view = reflectClassPrototype(
      lowerer,
      found.declarer,
      loc,
      classValueRef(lowerer, found.declarer, found.declarer.decl),
    );
    if (view !== null) {
      return {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.reflectSet",
          args: [
            lowerer.coerceToExpected(view, DYN),
            lowerer.coerceToExpected({ kind: "strLit", value: name, type: STRING, loc }, DYN),
            lowerer.coerceToExpected(value, DYN),
            lowerer.coerceToExpected(thisRef, DYN),
          ],
          type: BOOL,
          loc,
        },
        loc,
      };
    }
  }
  return {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: `%${found.declarer.def.name}.set:${name}`,
      args: [lowerer.upcastTo(thisRef, found.declarer.def.name), value],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** True when `info`'s EFFECTIVE constructor — its own, or the one
 * inherited through ctor-less bases — is a builtin error class's. Such
 * classes construct with the error argument rule, and their synthesized
 * constructors forward both checked-dynamic values to error.ctorOptions. */
export function inheritsBuiltinErrorCtor(lowerer: Lowerer, info: ClassInfo): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.builtinError) return true;
    if (c.ctor) return false;
  }
  return false;
}

/** The EventEmitter twin: a ctor-less chain into the emitter base
 * inherits `new C()` — zero arguments (the options bag fences). */
export function inheritsBuiltinEmitterCtor(lowerer: Lowerer, info: ClassInfo): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.builtinStream) return false; // the stream story owns the chain
    if (c.builtinEmitter) return true;
    if (c.ctor) return false;
  }
  return false;
}

/** The stream twin: a ctor-less chain into a runtime stream base
 * inherits `new C()` — zero arguments (the synthesized constructor runs
 * super() with default options; passing options through an inherited
 * constructor would need the literal at the new-site to plumb, so it
 * asks for a declared constructor instead). */
function inheritsBuiltinStreamCtor(lowerer: Lowerer, info: ClassInfo): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.builtinStream) return true;
    if (c.ctor) return false;
  }
  return false;
}

/** The run-time form of refuseInheritedBuiltinCtorArgs, for construction
 * from checked-dynamic code (`new F(options)` with F an untyped value
 * holding C), whose argument count is known only to the caller: a
 * runtimeFence located at C, or null when C's constructor takes its
 * arguments. */
export function inheritedBuiltinCtorFence(
  lowerer: Lowerer,
  info: ClassInfo,
  loc: SrcLoc,
): IrStmt | null {
  let feature: string | null = null;
  if (inheritsBuiltinStreamCtor(lowerer, info))
    feature = `new ${info.def.name.replace(/^%/, "")} with arguments through an inherited stream constructor (declare a constructor that passes an inline options object to super(...))`;
  else if (lowerer.inheritsBuiltinEmitterCtor(info))
    feature = "EventEmitter constructor options ('captureRejections')";
  if (feature === null) return null;
  // Located at the class, whose constructor takes no arguments.
  const at = info.decl !== null ? locOf(info.decl) : loc;
  const diag = unsupportedDiag("SC1090", at, feature);
  lowerer.runtimeFences.push(diag);
  const line =
    info.decl !== null
      ? ts.getLineAndCharacterOfPosition(ts.getSourceFileOfNode(info.decl), at.start).line + 1
      : null;
  const where = line !== null ? ` [${diag.code} at ${at.file}:${line}]` : "";
  return { kind: "runtimeFence", code: diag.code, message: `${diag.message}${where}`, loc };
}

/** `new C(args)` where C's constructor is the inherited runtime stream or
 * EventEmitter constructor (a ctor-less chain into the base): that
 * constructor takes zero arguments here (the options bag fences, like the
 * super() form), so arguments report at the first one. Applies to direct
 * construction and to construction through a class value of C. Stream
 * subclasses come first: their chain roots at the emitter too, but the
 * message should name the stream story. */
function refuseInheritedBuiltinCtorArgs(
  lowerer: Lowerer,
  info: ClassInfo,
  expr: ts.NewExpression,
): void {
  const first = expr.arguments?.nodes[0];
  if (first === undefined) return;
  if (inheritsBuiltinStreamCtor(lowerer, info)) {
    lowerer.noLowering(
      `new ${info.def.name.replace(/^%/, "")} with arguments through an inherited stream constructor`,
      first,
      "declare a constructor that passes an inline options object to super(...)",
    );
  }
  if (lowerer.inheritsBuiltinEmitterCtor(info)) {
    lowerer.unsupported("SC1090", first, "EventEmitter constructor options ('captureRejections')");
  }
}

/** Preserve argument evaluation order and option presence through builtin
 * and inherited Error constructors. Checked-dynamic conversion retains
 * Error identity and distinguishes a missing cause from undefined. */
/** `new AggregateError(errors, message, options)` in the spec's order:
 * the message and cause install first, then `errors` iterates (a
 * non-iterable throws out of the constructor). */
function aggregateErrorConstructor(lowerer: Lowerer, loc: SrcLoc): string {
  const name = "%aggregate.new";
  if (lowerer.liftedFnNamed(name) !== undefined) return name;
  const type: IrType = { kind: "object", className: "%AggregateError" };
  const context = newFnCtx(false, null, null, type);
  lowerer.fnStack.push(context);
  try {
    const params = ["errors", "message", "options"].map((id) => ({
      localId: id,
      name: id,
      type: DYN,
    }));
    const error = varRef("error", type, loc);
    /* AggregateError iterates its errors like Array.from and for-of, so a
     * non-iterable argument reports Node's kind wording ("number 5 is not
     * iterable (cannot read property Symbol(Symbol.iterator))"), not the
     * spread syntax text a user spread would throw. */
    const list = checkedIteratorPack(lowerer, varRef("errors", DYN, loc), "", loc);
    lowerer.liftedFns.push({
      name,
      params,
      returnType: type,
      locals: [
        ...params.map((p) => ({ id: p.localId, name: p.name, type: DYN, mutable: false })),
        { id: "error", name: "error", type, mutable: false },
        ...context.locals,
      ],
      body: [
        {
          kind: "varDecl",
          localId: "error",
          init: {
            kind: "libCall",
            fn: "error.newAggregate",
            args: [varRef("message", DYN, loc), varRef("options", DYN, loc)],
            type,
            loc,
          },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "error.aggregateSetErrors",
            args: [error, list],
            type: VOID,
            loc,
          },
          loc,
        },
        { kind: "return", value: error, loc },
      ],
      loc,
    });
  } finally {
    lowerer.fnStack.pop();
  }
  return name;
}

export function errorConstructorArgs(
  lowerer: Lowerer,
  args: readonly ts.Expression[],
  loc: SrcLoc,
  blame: ts.Node,
): IrExpr[] {
  if (args.length > 2)
    lowerer.unsupported("SC1090", blame, "Error constructors with more than two arguments");
  return [0, 1].map((i) => {
    const arg = args[i];
    if (!arg) return dynUndefinedExpr(loc);
    return lowerer.lowerExprExpecting(arg, DYN);
  });
}

/** The typed form of a builtin error constructor's argument pair
 * (errorConstructorArgs): the message alone when it is a native string, and
 * no argument for an absent or `undefined` one. Null when the construction
 * needs the checked-dynamic constructor: an options argument, whose `cause`
 * is read at run time, or a message JavaScript's ToString converts. The
 * typed constructors leave the error in the state the checked-dynamic ones
 * do for the same pair, without boxing the message. */
export function typedErrorConstructorArgs(args: readonly IrExpr[]): IrExpr[] | null {
  const [message, options] = args;
  if (args.length !== 2 || !isDynUndefined(options!)) return null;
  if (isDynUndefined(message!)) return [];
  return message!.kind === "dynFrom" && message.value.type.kind === "string"
    ? [message.value]
    : null;
}

/** `new Error(message, options)` of a runtime error class with the argument
 * pair errorConstructorArgs lowered. */
export function builtinErrorNew(className: string, args: readonly IrExpr[], loc: SrcLoc): IrExpr {
  const typed = typedErrorConstructorArgs(args);
  return {
    kind: "libCall",
    fn: typed ? "error.new" : "error.newOptions",
    args: typed ?? [...args],
    type: { kind: "object", className },
    loc,
  };
}

/** `new C(...)` of a registered PROGRAM class — the shared tail of the
 * identifier and namespace-qualified construction forms. */
/** `new Box(1)` / `new Box<string>("s")` — construction of a GENERIC
 * class resolves to the INSTANTIATION the expression's checker type names
 * (inference and explicit type arguments both land there; defaults apply).
 * The identity function for ordinary classes. */
function genericNewTarget(lowerer: Lowerer, expr: ts.NewExpression, info: ClassInfo): ClassInfo {
  if (!info.generic) return info;
  const t = lowerer.typeOf(expr);
  const mapped = lowerer.mapTypeOf(t);
  const instInfo = mapped?.kind === "object" ? lowerer.classes.get(mapped.className) : undefined;
  // Unmappable type arguments (or a poisoned instantiation): the site
  // reports the type it cannot compile — the instantiation's own
  // diagnostic (context-tagged) already told the deeper story.
  if (!instInfo || instInfo.generic) lowerer.badType(expr, t);
  return instInfo;
}

/** A class whose decoration provably throws has no reachable VALUE form:
 * the binding never initializes (the %init ReferenceError unwinds first),
 * so `new`, the class as a value, and `extends` all fence — reaching one
 * in compiled code would require executing past the throw. */
function fenceDecorationThrows(lowerer: Lowerer, info: ClassInfo, blame: ts.Node): void {
  if (info.decorationThrows === undefined) return;
  lowerer.unsupported(
    "SC1090",
    blame,
    `using the class '${info.def.jsName || info.def.name}' whose decoration provably throws ('${info.decorationThrows.name}' is an ambient name nothing defines — the class statement crashes before the binding exists)`,
  );
}

function lowerProgramClassNew(
  lowerer: Lowerer,
  expr: ts.NewExpression,
  declaredInfo: ClassInfo,
  loc: SrcLoc,
): IrExpr {
  const info = genericNewTarget(lowerer, expr, declaredInfo);
  fenceDecorationThrows(lowerer, info, expr);
  if (info.localClass)
    lowerer.unsupported(
      "SC1090",
      expr,
      "construction through a function-local class's internal name",
    );
  lowerer.noteEdge(`%${info.def.name}.constructor`);
  refuseInheritedBuiltinCtorArgs(lowerer, info, expr);
  // A ctor-less chain into a builtin error base inherits both arguments;
  // each synthesized constructor forwards the same pair to its base.
  // A constructor that names no parameter has no argument slot for a surplus
  // operand's effects; they come back as `trailing`, to run between the
  // (empty) argument list and the construction.
  const { args, trailing } = lowerer.inheritsBuiltinErrorCtor(info)
    ? { args: lowerer.errorConstructorArgs(expr.arguments?.nodes ?? [], loc, expr), trailing: [] }
    : completeCallArgs(lowerer, expr.arguments?.nodes ?? [], info.ctorParams, loc, expr);
  for (let current: ClassInfo | null = info; current; current = current.base) {
    if (current.def.baseValueGlobal) {
      // The construction reads the class value as its callee, so nothing
      // may run between the arguments and that read.
      if (trailing.length > 0)
        lowerer.unsupported(
          "SC1090",
          expr,
          "surplus arguments with side effects (JS evaluates surplus arguments to a function without a rest parameter, then drops them; only effect-free surplus arguments compile)",
        );
      return constructedValue(lowerer, info, {
        kind: "newValue",
        callee: classValueRef(lowerer, info, expr),
        args,
        type: { kind: "object", className: info.def.name },
        loc,
      });
    }
  }
  return withTrailingEffects(
    constructedValue(lowerer, info, {
      kind: "new",
      className: info.def.name,
      args,
      type: { kind: "object", className: info.def.name },
      loc,
    }),
    trailing,
  );
}

/** The supported map layout a contextual type pins for `new Map()`: the type
 * itself, or the single map arm of a union — a nullable annotation such as
 * `Map<K, V> | undefined`, or `ReadonlyMap<K, V> | undefined`, where a Map
 * value can only inhabit the map arm and the no-argument constructor gives
 * the checker nothing to infer the type arguments from. */
function contextualMapLayout(lowerer: Lowerer, ctx: ts.Type): IrType | null {
  const mapped = lowerer.mapTypeOf(ctx);
  if (mapped?.kind === "map") return mapped;
  if (mapped?.kind !== "union") return null;
  const arms = (lowerer.unions.get(mapped.unionId)?.arms ?? []).filter(
    (arm): arm is IrType & { kind: "map" } => arm.kind === "map",
  );
  return arms.length === 1 ? arms[0]! : null;
}

function assignedThisFieldType(lowerer: Lowerer, expr: ts.NewExpression): IrType | null {
  const parent = expr.parent;
  if (
    !ts.isBinaryExpression(parent) ||
    parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    parent.right !== expr ||
    !ts.isPropertyAccessExpression(parent.left) ||
    parent.left.expression.kind !== ts.SyntaxKind.ThisKeyword
  ) {
    return null;
  }
  return lowerer.currentClass?.fields.get(parent.left.name.text) ?? null;
}

/** An array element read that construction narrows to a class value with a
 * check (`%new.callee`, which throws "is not a constructor"). */
interface NarrowedConstructorRead {
  read: IrExpr;
  check: string;
  unionT: IrType & { kind: "union" };
  calleeT: IrType & { kind: "classval" };
  message: IrExpr;
}

/** `new arr[i](args)` through a narrowed element read: an interned lifted
 * function takes the read and the completed arguments, which evaluate in
 * that order as call arguments, then runs the check and constructs. JS
 * evaluates the arguments before it checks that the callee constructs, and
 * the arguments stay in the one call, where a spread's argument pack lives
 * until every argument has read it. */
function checkedElementConstruction(
  lowerer: Lowerer,
  info: ClassInfo,
  narrowed: NarrowedConstructorRead,
  args: IrExpr[],
  loc: SrcLoc,
): IrExpr {
  const type: IrType = { kind: "object", className: info.def.name };
  const key = `newChecked:${narrowed.check}:${info.def.name}:${args.map((a) => typeKey(a.type)).join(",")}`;
  let name = lowerer.valueHelpers.get(key);
  if (!name) {
    name = keyedHelperName(lowerer, "%new.checked", key);
    lowerer.valueHelpers.set(key, name);
    const params: IrParam[] = [
      { localId: "value", name: "value", type: narrowed.unionT },
      { localId: "message", name: "message", type: STRING },
      ...args.map((arg, i) => ({ localId: `arg.${i}`, name: `arg${i}`, type: arg.type })),
    ];
    lowerer.liftedFns.push({
      name,
      params,
      returnType: type,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body: [
        {
          kind: "return",
          value: {
            kind: "newValue",
            callee: {
              kind: "call",
              callee: narrowed.check,
              args: [varRef("value", narrowed.unionT, loc), varRef("message", STRING, loc)],
              type: narrowed.calleeT,
              loc,
            },
            args: params.slice(2).map((p) => varRef(p.localId, p.type, loc)),
            type,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return {
    kind: "call",
    callee: name,
    args: [narrowed.read, narrowed.message, ...args],
    type,
    loc,
  };
}
/** `new x.someLibMethod(...)`: a built-in method is not a constructor.
 * Node evaluates the receiver, reads the member, evaluates the arguments,
 * then throws `TypeError: <callee> is not a constructor` (V8 prints an
 * anonymous intermediate value as `(intermediate value)`). On a typed
 * receiver and on %Iterator.prototype% the member is the built-in method.
 * Any other checked-dynamic receiver may hold any value: the read throws
 * Node's TypeError for undefined and null before any argument evaluates
 * and runs an accessor, and a function it answers constructs as for any
 * dynamic callee. Null otherwise. */
function lowerNonConstructorNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  let callee = expr.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return null;
  if (!lowerer.isStdlibMember(callee)) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(callee.name);
  const method = symbol?.declarations?.some(
    (decl) => ts.isMethodSignatureDeclaration(decl) || ts.isMethodDeclaration(decl),
  );
  if (!method) return null;
  const args = expr.arguments?.nodes ?? [];
  if (args.some(ts.isSpreadElement)) return null;
  const loc = locOf(expr);
  let receiver = callee.expression;
  while (ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
  const left =
    ts.isClassExpression(receiver) ||
    ts.isFunctionExpression(receiver) ||
    ts.isArrowFunction(receiver)
      ? "(intermediate value)"
      : ts.getTextOfNode(receiver);
  const message = `${left}.${callee.name.text} is not a constructor`;
  const recv = lowerer.lowerExpr(receiver);
  // %Iterator.prototype% (scr_js_iterator.c) holds the runtime's helpers.
  const intrinsic = recv.kind === "libCall" && recv.fn === "iterator.prototype";
  if (intrinsic || (recv.type.kind !== "dyn" && recv.type.kind !== "union")) {
    const stmts: IrStmt[] = [
      { kind: "exprStmt", expr: recv, loc: locOf(receiver) },
      ...args.map((arg): IrStmt => ({
        kind: "exprStmt",
        expr: lowerer.lowerExpr(arg),
        loc: locOf(arg),
      })),
    ];
    return {
      kind: "seqExpr",
      stmts,
      result: nodeThrowExpr(1, "", message, DYN, loc),
      type: DYN,
      loc,
    };
  }
  const member = lowerer.declareHiddenLocal("%newMember", DYN);
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: member.id,
      init: {
        kind: "dynKeyGet",
        key: strLit(callee.name.text, loc),
        value: lowerer.coerceToExpected(recv, DYN),
        type: DYN,
        loc: locOf(callee),
      },
      loc: locOf(callee),
    },
  ];
  const argRefs = args.map((arg): IrExpr => {
    const local = lowerer.declareHiddenLocal("%newArg", DYN);
    stmts.push({
      kind: "varDecl",
      localId: local.id,
      init: lowerer.coerceToExpected(lowerer.lowerExpr(arg), DYN),
      loc: locOf(arg),
    });
    return varRef(local.id, DYN, loc);
  });
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "ternary",
      cond: {
        kind: "dynTest",
        test: "function",
        value: varRef(member.id, DYN, loc),
        type: BOOL,
        loc,
      },
      then: checkedClassConstruction(
        lowerer,
        varRef(member.id, DYN, loc),
        argRefs,
        loc,
        `${left}.${callee.name.text}`,
      ),
      else_: nodeThrowExpr(1, "", message, DYN, loc),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** Map, Set and the error classes construct in lowerNew's identifier
 * branch, which a module member alias of one (`new mod.M()`) also takes. */
function isCollectionOrErrorClass(ref: BuiltinClassRef | null): boolean {
  return ref?.kind === "collection" || ref?.kind === "error";
}

/** `new url.URL(...)` / `new url.URLSearchParams(...)`: the member of a
 * node:url binding (a namespace import, a require result, or an import=
 * alias) resolves to the stdlib class symbol the named import binds, so the
 * construction takes the same lowering. A binding that holds the class
 * (`const U = url.URL`) follows its initializer to the same symbol. */
/** `new RegExp(pattern, flags?)` and, with `what` naming the bare call form,
 * `RegExp(pattern, flags?)`: Node runs the same constructor, so both lower to
 * the same runtime construction (scr_regex.c's libregexp engine). The pattern
 * compiles EAGERLY, so bad input throws Node's catchable SyntaxError at
 * construction. Checked arguments retain native regexes and perform runtime
 * coercion. */
export function lowerRegExpConstruction(
  lowerer: Lowerer,
  at: ts.Node,
  args: readonly ts.Expression[],
  loc: SrcLoc,
  what: string,
): IrExpr {
  if (args.length > 2) {
    lowerer.noLowering(`${what} with ${args.length} arguments`, at);
  }
  if (args.some(ts.isSpreadElement)) lowerer.noLowering(`${what} with spread arguments`, at);
  return regExpFromValues(
    lowerer,
    args.map((arg) => lowerer.lowerExpr(arg)),
    args,
    loc,
  );
}

/** The construction Node's RegExp builtin performs over already-lowered
 * pattern/flags values, in that order. `nodes` names the source each value
 * came from (a synthesized value leaves its slot undefined). */
function regExpFromValues(
  lowerer: Lowerer,
  values: readonly (IrExpr | undefined)[],
  nodes: readonly (ts.Expression | undefined)[],
  loc: SrcLoc,
): IrExpr {
  // The statically spelled form below needs a string or undefined in
  // each slot. Every other value — a `dyn` or `regex` argument, and
  // any primitive or object the static form cannot spell, such as a
  // boolean, number or null flags argument — reaches the runtime's
  // JavaScript ToString, exactly the coercion the spec's RegExp
  // builtin performs, so an invalid flags string throws Node's
  // SyntaxError at construction instead of refusing the build.
  const stringSlot = (value: IrExpr): boolean =>
    value.type.kind === "string" ||
    value.type.kind === "undefinedT" ||
    (value.type.kind === "union" &&
      (lowerer.unions
        .get(value.type.unionId)
        ?.arms.every((arm) => arm.kind === "string" || arm.kind === "undefinedT") ??
        false));
  if (
    values.some(
      (value) =>
        value !== undefined &&
        (value.type.kind === "dyn" || value.type.kind === "regex" || !stringSlot(value)),
    )
  ) {
    const checked = [0, 1].map((index): IrExpr => {
      const value = values[index];
      const node = nodes[index];
      if (value === undefined) return dynUndefinedExpr(loc);
      return node === undefined
        ? lowerer.coerceToExpected(value, DYN)
        : lowerer.coerceInto(node, value, DYN);
    });
    return {
      kind: "libCall",
      fn: "regex.newChecked",
      args: checked,
      type: { kind: "regex" },
      loc,
    };
  }
  // Every slot reaches here as a string or a nullish cover of one: the
  // checked path above took every other value.
  const strArg = (index: number): IrExpr => {
    const v = values[index];
    const node = nodes[index];
    const at = node === undefined ? loc : locOf(node);
    if (v === undefined) return { kind: "strLit", value: "", type: STRING, loc };
    const empty: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    if (v.type.kind === "undefinedT") {
      if (v.kind === "unitLit") return empty;
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: lowerer.coerceToExpected(v, DYN), loc: at }],
        result: empty,
        type: STRING,
        loc,
      };
    }
    if (v.type.kind === "union") {
      return { kind: "nullish", left: v, right: empty, type: STRING, loc: at };
    }
    return v;
  };
  const pattern = strArg(0);
  const flags = strArg(1);
  // Node accepts the 'd' flag the engine does not have; a literal
  // flags string refuses here like the literal regex form.
  const flagNode = nodes[1];
  if (flags.kind === "strLit" && flagNode !== undefined && flags.value.includes("d")) {
    lowerer.unsupported("SC1120", flagNode, "the regex 'd' flag (match indices)");
  }
  return {
    kind: "libCall",
    fn: "regex.new",
    args: [pattern, flags],
    type: { kind: "regex" },
    loc,
  };
}

function stdlibUrlClassOf(
  lowerer: Lowerer,
  callee: ts.Expression,
): "URL" | "URLSearchParams" | null {
  const classNamed = (sym: ts.Symbol | undefined): "URL" | "URLSearchParams" | null => {
    if (!sym || !lowerer.isStdlibSymbol(sym)) return null;
    const name = ts.symbolName(sym);
    return name === "URL" || name === "URLSearchParams" ? name : null;
  };
  const aliased = (raw: ts.Symbol | undefined): ts.Symbol | undefined =>
    raw && raw.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(raw) : raw;
  let selected: ts.Expression = callee;
  for (let hops = 0; hops < 4; hops++) {
    while (ts.isParenthesizedExpression(selected)) selected = selected.expression;
    if (ts.isPropertyAccessExpression(selected) && !selected.questionDotToken) {
      return classNamed(aliased(lowerer.checker.getSymbolAtLocation(selected.name)));
    }
    if (!ts.isIdentifier(selected)) return null;
    const sym = aliased(lowerer.checker.getSymbolAtLocation(selected));
    if (!sym) return null;
    const known = classNamed(sym);
    if (known !== null) return known;
    const decl = sym.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return null;
    let next: ts.Expression = decl.initializer;
    while (ts.isParenthesizedExpression(next)) next = next.expression;
    if (next === selected) return null;
    selected = next;
  }
  return null;
}

/** True when the callee names the fs module's Utf8Stream class — either
 * `fs.Utf8Stream` or a named import of the same class. */
function isUtf8StreamRef(lowerer: Lowerer, callee: ts.Expression): boolean {
  let e = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const bi = ts.isIdentifier(e)
    ? lowerer.builtinImportOf(e)
    : ts.isPropertyAccessExpression(e) && !e.questionDotToken
      ? lowerer.builtinMemberOf(e)
      : null;
  return bi !== null && bi.module === "fs" && bi.member === "Utf8Stream";
}

/** `new fs.Utf8Stream(options?)`: the buffered file writer as a
 * checked-dynamic handle (scr_fs_utf8_stream.c). The options record crosses
 * as one dyn value for the runtime's Node-order checks. */
function lowerUtf8StreamNew(lowerer: Lowerer, expr: ts.NewExpression, loc: SrcLoc): IrExpr | null {
  if (!isUtf8StreamRef(lowerer, expr.expression)) return null;
  const args = expr.arguments?.nodes ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      `new fs.Utf8Stream with ${args.length} arguments`,
      expr,
      "the constructor is new fs.Utf8Stream([options])",
    );
  }
  let options: IrExpr = dynUndefinedExpr(loc);
  if (args[0] !== undefined) {
    const raw = lowerer.lowerExpr(args[0]);
    if (raw.type.kind === "dyn") {
      options = raw;
    } else if (raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
      options = { kind: "dynFrom", value: raw, type: DYN, loc };
    } else {
      lowerer.noLowering(
        `new fs.Utf8Stream with a '${lowerer.fmt(raw.type)}' options value`,
        args[0],
        "the options are a plain object",
      );
    }
  }
  return { kind: "libCall", fn: "fs.utf8StreamNew", args: [options], type: DYN, loc };
}

export function lowerNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr {
  const loc = locOf(expr);
  // Constructing a Node 24 global the native runtime does not provide
  // (WebSocket, FormData, …): the value a read answers refuses construction
  // (host-global-values.ts), so the construction is that refusal — SC2020,
  // which a JavaScript source defers to the throw at this statement.
  {
    const hostGlobal = hostGlobalNameOfRead(lowerer, expr.expression);
    /* WebSocket keeps its native client: `new WebSocket(url)` lowers below
     * (builtins/websocket.ts) and only the value read answers the
     * constructor value. Every other listed global refuses construction. */
    if (hostGlobal !== null && hostGlobal !== "WebSocket")
      lowerer.hostGlobalFence(hostGlobal, expr.expression);
  }
  // The deprecated `new Buffer(...)` (containers/bytes.ts).
  {
    const buffer = lowerBufferConstruct(lowerer, expr);
    if (buffer) return buffer;
  }
  // new Function(...): Node's EvalError under
  // --disallow-code-generation-from-strings (code-generation.ts).
  if (codeGenerationCalleeOf(lowerer, expr.expression) === "Function")
    return lowerCodeGenerationCall(lowerer, expr, "Function");
  // `new <temporal>.X(...)`: Node 24 has no such global (node-values.ts),
  // so the callee's root read throws the ReferenceError before any argument
  // evaluates.
  {
    const root = ambientUndefVarRootOf(lowerer, expr.expression);
    if (
      root !== null &&
      isNodeUndefinedGlobalRoot(lowerer, root, lowerer.checker.getSymbolAtLocation(root))
    ) {
      const t =
        ambientUndefReadType(lowerer, expr) ?? contextualUndefReadType(lowerer, expr) ?? F64;
      return nsUndefRead(lowerer, root.text, expr, t);
    }
  }
  // `new (require("./x").C)()`: the module's %init at the require's
  // position, then construction through the member as for a binding.
  if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken) {
    const req = inlineNamespaceRequireOf(lowerer, expr.expression.expression);
    if (req !== null && !lowerer.inlineRequireInitDone.has(req.call)) {
      return lowerWithInlineRequireInit(lowerer, req, () => lowerNew(lowerer, expr));
    }
  }
  // `new dgram.Socket(type | options[, listener])`: Node's own Socket
  // constructor — the same native socket createSocket builds.
  {
    const socket = lowerDgramSocketNew(lowerer, expr);
    if (socket) return socket;
  }
  // `new dns.Resolver(options?)` / `new dns.promises.Resolver(options?)`:
  // the module's Resolver class builds a stub-resolver handle value.
  {
    const resolver = lowerDnsResolverNew(lowerer, expr);
    if (resolver) return resolver;
  }
  // `new url.URL(input)` / `new url.URLSearchParams(init?)`: the node:url
  // member names the same class the named import does, so both take the
  // class's own lowering (including its argument diagnostics).
  {
    const urlClass = stdlibUrlClassOf(lowerer, expr.expression);
    if (urlClass === "URL") return lowerUrlNew(lowerer, expr);
    if (urlClass === "URLSearchParams") return lowerSearchParamsNew(lowerer, expr, loc);
  }
  // `new URLPattern(...)`: the runtime compiles and matches the pattern
  // (urlpattern.ts).
  {
    const pattern = lowerUrlPatternNew(lowerer, expr);
    if (pattern) return pattern;
  }
  // `new fs.Utf8Stream(options?)`: the fs module's buffered file writer.
  {
    const utf8 = lowerUtf8StreamNew(lowerer, expr, loc);
    if (utf8) return utf8;
  }
  // `new util.TextEncoder()` / `new util.TextDecoder()`: the util module's
  // members are the global classes of the same name in Node
  // (global-values.ts GLOBAL_MEMBERS), so they take the global
  // construction's lowering.
  if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken) {
    const member = lowerer.builtinMemberOf(expr.expression);
    if (
      member !== null &&
      isGlobalMember(member) &&
      (member.member === "TextEncoder" || member.member === "TextDecoder")
    )
      return lowerTextCodecNew(lowerer, expr, member.member);
  }
  const wrapper = lowerWrapperNew(lowerer, expr);
  if (wrapper) return wrapper;
  const abstractIterator = lowerIteratorNew(lowerer, expr);
  if (abstractIterator) return abstractIterator;
  const nonConstructor = lowerNonConstructorNew(lowerer, expr);
  if (nonConstructor) return nonConstructor;
  const worker = lowerWorkerNew(lowerer, expr);
  if (worker) return worker;
  const readlineUi = lowerReadlineUiNew(lowerer, expr) ?? lowerReadlineInterfaceNew(lowerer, expr);
  if (readlineUi) return readlineUi;
  const channel =
    lowerMessageChannelNew(lowerer, expr) ??
    lowerMessagePortNew(lowerer, expr) ??
    lowerBroadcastChannelNew(lowerer, expr);
  if (channel) return channel;
  // `new WebSocket(url[, protocols])`: the runtime dials, upgrades and
  // carries the connection (websocket.ts).
  const webSocket = lowerWebSocketNew(lowerer, expr);
  if (webSocket) return webSocket;
  let intlConstructor = expr.expression;
  if (ts.isIdentifier(intlConstructor)) {
    const symbol = lowerer.resolveValueSymbol(intlConstructor);
    const declaration = symbol ? symbol.valueDeclaration : undefined;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer)
      intlConstructor = declaration.initializer;
  }
  const intl = ts.isPropertyAccessExpression(intlConstructor)
    ? lowerer.stdlibGlobalMember(intlConstructor, "Intl")
    : null;
  if (intl === "NumberFormat" || intl === "DateTimeFormat" || intl === "ListFormat")
    return lowerIntlFormatterNew(lowerer, expr, intl);
  if (intl && intl !== "Segmenter")
    lowerer.noLowering(
      `new Intl.${intl}`,
      expr,
      undefined,
      lowerer.checker.getSymbolAtLocation(expr.expression),
    );
  const valueReturning = lowerValueReturningConstructorNew(lowerer, expr);
  if (valueReturning) return valueReturning;
  const instanceConstructor = lowerInstanceConstructorNew(lowerer, expr);
  if (instanceConstructor) return instanceConstructor;
  const objectFactory = lowerObjectFactoryNew(lowerer, expr);
  if (objectFactory) return objectFactory;
  const constructorRefusal = objectReturningConstructorRefusal(lowerer, expr);
  if (constructorRefusal !== null) lowerer.unsupported("SC1090", expr, constructorRefusal);
  let selected: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(selected)) selected = selected.expression;
  if (ts.isConditionalExpression(selected)) {
    const yes = exactClassOfReceiver(lowerer, selected.whenTrue);
    const no = exactClassOfReceiver(lowerer, selected.whenFalse);
    if (yes && no && !yes.classDecorators && !no.classDecorators) {
      const yesType: IrType = { kind: "object", className: yes.def.name };
      const noType: IrType = { kind: "object", className: no.def.name };
      const type: IrType =
        yes === no
          ? yesType
          : {
              kind: "union",
              unionId: lowerer.unions.intern(sortArms([yesType, noType])),
            };
      return {
        kind: "ternary",
        cond: lowerer.lowerCondition(selected.condition),
        then: lowerer.coerceInto(expr, lowerProgramClassNew(lowerer, expr, yes, loc), type),
        else_: lowerer.coerceInto(expr, lowerProgramClassNew(lowerer, expr, no, loc), type),
        type,
        loc,
      };
    }
  }
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === "Segmenter" &&
    lowerer.isStdlibGlobal(expr.expression.expression, "Intl")
  ) {
    const args = expr.arguments?.nodes ?? [];
    if (args.length > 2) lowerer.noLowering(`Intl.Segmenter with ${args.length} arguments`, expr);
    const dynArg = (arg: ts.Expression | undefined): IrExpr => {
      if (arg === undefined)
        return lowerer.coerceToExpected(
          { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
          DYN,
        );
      if (ts.isSpreadElement(arg))
        lowerer.noLowering("Intl.Segmenter options as a spread argument", arg);
      const value = lowerer.lowerExprExpecting(arg, DYN);
      if (value.type.kind === "dyn") return value;
      if (value.type.kind === "void") lowerer.badType(arg, lowerer.typeOf(arg));
      return lowerer.coerceInto(arg, value, DYN);
    };
    // Grapheme segmentation is the engine-free table-driven segmenter
    // (scr_grapheme.c). NOTE: once ICU is established everywhere, this fast
    // path is deleted in favor of ICU's character iterator (design I4).
    if (args.length === 0)
      return { kind: "libCall", fn: "intl.segmenterNew", args: [], type: DYN, loc };
    return {
      kind: "libCall",
      fn: "icu.segmenterNew",
      args: [dynArg(args[0]), dynArg(args[1])],
      type: DYN,
      loc,
    };
  }
  // `new XRWebGLLayer(...)` where the callee names a global only a
  // types-only package declares: Node throws the ReferenceError at the
  // callee read, before any argument runs (the ambient-namespace stance,
  // one identifier deep).
  if (ts.isIdentifier(expr.expression)) {
    if (ambientTypesOnlyGlobalSymbolOf(lowerer, expr.expression) !== null) {
      // The read throws before the construction runs; its value is typed for
      // the slot it lands in, and the checked-dynamic value converts into a
      // declared type where one names it (the conversion never runs).
      const t = ambientUndefReadType(lowerer, expr) ?? DYN;
      return nsUndefRead(lowerer, expr.expression.text, expr, t);
    }
  }
  // A constructor Node's linker proved missing never runs: the program
  // throws the link error before any module evaluates, so the construction
  // is a dead value (lowering it as a refusal would fail a program Node
  // rejects at start-up with a different message).
  if (ts.isIdentifier(expr.expression)) {
    const unbound = missingLinkRead(lowerer, expr.expression);
    if (unbound !== null) return unbound;
  }
  // A package declaration without a compiled constructor cannot provide
  // a runtime value. Report the package at the construction site.
  {
    const pkg = ts.isIdentifier(expr.expression)
      ? lowerer.npmPackageOfSymbol(lowerer.resolveValueSymbol(expr.expression) ?? undefined)
      : null;
    if (pkg) {
      lowerer.pushDiag(unsupportedPackageValueDiag(pkg, loc));
      throw new PoisonError();
    }
  }

  // `new events.EventEmitter()` — the namespace-member (and CJS
  // `require('events').EventEmitter`) construction form: the property's
  // symbol resolves to the same ambient class as the named import.
  if (ts.isPropertyAccessExpression(expr.expression) && ts.isIdentifier(expr.expression.name)) {
    const memberSym = lowerer.checker.getSymbolAtLocation(expr.expression.name);
    const resolved =
      memberSym && memberSym.flags & ts.SymbolFlags.Alias
        ? lowerer.checker.getAliasedSymbol(memberSym)
        : memberSym;
    if (isEventEmitterAsyncResourceSymbol(lowerer, resolved))
      return lowerEventEmitterAsyncResourceConstruction(lowerer, expr, loc);
    const emitterInfo = lowerer.builtinEmitterInfoOf(resolved);
    if (emitterInfo) {
      if ((expr.arguments?.nodes ?? []).length > 0) {
        lowerer.unsupported(
          "SC1090",
          expr.arguments!.nodes[0]!,
          "EventEmitter constructor options ('captureRejections')",
        );
      }
      return {
        kind: "libCall",
        fn: "emitter.new",
        args: [],
        type: { kind: "object", className: RUNTIME_EMITTER_CLASS },
        loc,
      };
    }
    // `new stream.Readable({...})` — the namespace-member (and CJS
    // `require('stream').Readable`) construction form.
    const fsStreamNs = fsStreamClassOf(lowerer, resolved);
    if (fsStreamNs) return lowerFsStreamNew(lowerer, expr, fsStreamNs);
    const streamInfoNs = builtinStreamInfoOf(lowerer, resolved);
    if (streamInfoNs) return lowerStreamNew(lowerer, expr, streamInfoNs);
    // `new zlib.Gzip(options?)` — the zlib stream classes.
    const zlibModeNs = zlibStreamModeOf(lowerer, resolved);
    if (zlibModeNs !== null) {
      const what = `new zlib.${zlibClassName(zlibModeNs)}`;
      return lowerZlibStreamNew(lowerer, expr.arguments?.nodes ?? [], zlibModeNs, what, expr, loc);
    }
    // `new N.C(...)` / `new a.Point(...)` — construction through a
    // USER namespace qualifier (import= alias chains included): the
    // member resolves to the registered program class, guarded by the
    // namespace source-order fences (lower-namespaces.ts).
    if (!expr.expression.questionDotToken && nsMemberIdentOf(lowerer, expr.expression)) {
      if (memberSym) fenceEarlyNsMemberRef(lowerer, expr.expression, memberSym);
      // resolveValueSymbol (not the bare alias chase): the reference
      // must flush deferred collection diagnostics like any other.
      const classSym = lowerer.resolveValueSymbol(expr.expression.name);
      const info = classSym ? lowerer.classBySymbol.get(classSym) : undefined;
      // Qualified spellings of a rebindable decorated class (an import=
      // alias chain landing on it) cannot construct the declaration
      // directly — the decoration result decides. The bare-name path
      // routes through the class VALUE; the qualified one fences.
      if (info?.classDecorators?.valueGlobalId !== undefined) {
        lowerer.unsupported(
          "SC1090",
          expr,
          "constructing a decorated class through a qualified name (a replacing decorator rebinds the class name — construct through the bare name)",
        );
      }
      if (info && !info.localClass) return lowerProgramClassNew(lowerer, expr, info, loc);
      // A namespace export can hold a class returned by a factory.
      // Let the class-value path below preserve that constructor's
      // lexical environment instead of requiring a class declaration.
    }
    // `new B.C()` where B is an AMBIENT namespace (fundule merges
    // included): Node evaluates the callee first and throws
    // ReferenceError before any argument runs — undefRead reproduces it
    // exactly.
    if (!expr.expression.questionDotToken) {
      const ambientRoot = ambientNsRootOf(lowerer, expr.expression.expression);
      if (ambientRoot !== null) {
        const t = ambientUndefReadType(lowerer, expr);
        if (t) return nsUndefRead(lowerer, ambientRoot.text, expr, t);
      }
    }
    // Construction through a CJS export member tsgo types `any`
    // (expando members — `new module.exports.Sub()` / `new
    // exports.Sub()` in-file, `new C.Sub()` through the require
    // binding): the member IS its pre-registered export global —
    // construction dispatches through the class VALUE, the classval
    // path's newValue with the global as the callee. Resolution is the
    // member-export symbol's; the class collects on demand (a body
    // lowering ahead of the assignment statement).
    if (
      !expr.expression.questionDotToken &&
      ((isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program) &&
        (isModuleExportsAccess(expr.expression.expression) ||
          (ts.isIdentifier(expr.expression.expression) &&
            expr.expression.expression.text === "exports" &&
            !lowerer.peekLocal(expr.expression.expression) &&
            !lowerer.globalOf(expr.expression.expression)))) ||
        lowerer.cjsLocalModuleBindingOf(expr.expression.expression) ||
        (ts.isIdentifier(expr.expression.name) &&
          lowerer.cjsWholeExportMemberOf(expr.expression.expression, expr.expression.name.text)))
    ) {
      // Candidate symbols for the export global: the member symbol as
      // spelled, its alias-chased resolution (resolveValueSymbol carries
      // the dep-module fallback tsgo needs at member-use sites), and the
      // in-file module-export symbol.
      const candidates = [
        memberSym,
        resolved,
        lowerer.resolveValueSymbol(expr.expression.name) ?? undefined,
        lowerer.cjsModuleExportSymbol(ts.getSourceFileOfNode(expr), expr.expression.name.text),
      ];
      const exportSym = candidates.find((s) => s !== undefined);
      const g = candidates
        .map((s) => (s ? lowerer.globalsBySymbol.get(s) : undefined))
        .find((x) => x !== undefined);
      if (g && g.type.kind === "classval") {
        const info =
          lowerer.classes.get(g.type.className) ??
          propertyAssignedClassInfoOf(lowerer, exportSym) ??
          lowerer.classes.get(g.type.className);
        if (info && !info.generic) {
          lowerer.noteEdge(`%${info.def.name}.constructor`);
          const below = (c: ClassInfo): void => {
            for (const s of c.subclasses) {
              lowerer.noteEdge(`%${s.def.name}.constructor`);
              below(s);
            }
          };
          below(info);
          const callee: IrExpr = { kind: "varRef", localId: g.id, type: g.type, loc };
          const args = lowerer.completeArgs(
            expr.arguments?.nodes ?? [],
            info.ctorParams,
            loc,
            expr,
          );
          return constructedFromValue(
            lowerer,
            info,
            {
              kind: "newValue",
              callee,
              args,
              type: { kind: "object", className: info.def.name },
              loc,
            },
            expr,
          );
        }
      }
    }
  }
  // `new http.Server([options][, handler])` — the constructor spelling
  // of http.createServer (Node's Server class IS the factory's
  // product); routed to lower-server ahead of the stdlib-ctor fences.
  {
    const httpServer = lowerHttpServerNew(lowerer, expr);
    if (httpServer) return httpServer;
  }
  // `new net.Socket([options])` — an unconnected socket (lower-server).
  {
    const netSocket = lowerNetSocketNew(lowerer, expr);
    if (netSocket) return netSocket;
  }
  // `new tls.TLSSocket(socket, options)` — the server-mode wrap of an open
  // socket (lower-server).
  {
    const tlsServer = lowerTlsServerNew(lowerer, expr);
    if (tlsServer !== null) return tlsServer;
    const tlsSocket = lowerTlsSocketNew(lowerer, expr);
    if (tlsSocket) return tlsSocket;
  }
  // `new http.Agent(opts?)` / `new https.Agent(opts?)` — the Agent
  // handle (lower-server): getName/destroy/counters through the dyn
  // handle ops, requests thread it via the agent option.
  {
    const agent = lowerHttpAgentNew(lowerer, expr);
    if (agent) return agent;
  }
  // `new crypto.X509Certificate(data)` — the Dirent-style data record:
  // the certificate's lowered members (fingerprint — the SHA-1 of the
  // DER, uppercase colon-separated — plus the validFrom/validTo
  // validity window in Node's ASN1_TIME_print shape) compute AT
  // CONSTRUCTION, when Node parses too, so unparseable input throws
  // Node's exact PEM error here (ERR_OSSL_PEM_NO_START_LINE) and the
  // handle never exists. Both import forms (`crypto.X509Certificate`
  // through the namespace, named `X509Certificate`); a PEM string or
  // Buffer takes the static helper, and any other argument type goes
  // through the runtime's dispatch (crypto.x509RawDyn) so a dynamic
  // value parses or throws Node's argument error. mapType interns the
  // matching record, so locals and the composed member reads all flow.
  // The data argument feeds THREE field computations, so construction
  // goes through an interned helper whose parameter evaluates it exactly
  // once.
  // It runs before the standard-library constructor fence below, which
  // also sees `const X = require("crypto").X509Certificate` as the
  // builtin class.
  {
    const callee = expr.expression;
    const isX509 =
      (ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "X509Certificate" &&
        lowerer.builtinNamespaceModuleOf(callee.expression) === "crypto") ||
      (ts.isIdentifier(callee) &&
        (() => {
          const bi = lowerer.builtinImportOf(callee);
          return bi?.module === "crypto" && bi.member === "X509Certificate";
        })());
    if (isX509) {
      const args: readonly ts.Expression[] = expr.arguments?.nodes ?? [];
      if (args.length > 1) {
        lowerer.noLowering(
          "X509Certificate with this argument shape",
          expr,
          "the supported form is new X509Certificate(data)",
        );
      }
      const t = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (t?.kind !== "record") lowerer.badType(expr, lowerer.typeOf(expr));
      const arg = args[0];
      // A statically known PEM string or Buffer takes the field-by-field
      // helper. Any other argument — `unknown`, `any`, a primitive, a
      // union — becomes a dynamic value the runtime dispatches on: a
      // string or Buffer parses as those do, and every other value throws
      // Node's ERR_INVALID_ARG_TYPE for "buffer" (Node validates the
      // argument before it parses, so the error names the received value).
      // No argument at all reads as Node's undefined.
      const staticType = arg === undefined ? null : lowerer.mapTypeOf(lowerer.typeOf(arg));
      const isStatic =
        staticType?.kind === "string" || (staticType?.kind === "bytes" && staticType.elem === "u8");
      if (arg !== undefined && isStatic)
        return x509RecordCall(lowerer, lowerer.lowerExpr(arg), t, loc);
      const decoded: IrExpr = {
        kind: "libCall",
        fn: "crypto.x509RawDyn",
        args: [arg === undefined ? dynUndefinedExpr(loc) : lowerer.lowerExprExpecting(arg, DYN)],
        type: BYTES_U8,
        loc,
      };
      return x509RecordCall(lowerer, decoded, t, loc, true);
    }
  }
  // `new crypto.Certificate()` — the SPKAC class. Its instance holds no
  // state (Node's methods read their argument), so the value is the empty
  // record that mapType interns for the class; builtins/certificate.ts
  // lowers the three methods against the argument alone.
  {
    const callee = expr.expression;
    const isCertificate =
      (ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "Certificate" &&
        lowerer.builtinNamespaceModuleOf(callee.expression) === "crypto") ||
      (ts.isIdentifier(callee) &&
        (() => {
          const bi = lowerer.builtinImportOf(callee);
          return bi?.module === "crypto" && bi.member === "Certificate";
        })());
    if (isCertificate) {
      const args: readonly ts.Expression[] = expr.arguments?.nodes ?? [];
      const t = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (t?.kind !== "record") lowerer.badType(expr, lowerer.typeOf(expr));
      const value = { kind: "recordLit" as const, fields: [], type: t, loc };
      if (args.length === 0) return value;
      // Node's constructor ignores its arguments, but still evaluates
      // them; keep that so a throwing argument throws here too.
      return {
        kind: "seqExpr",
        stmts: args.map((a) => ({
          kind: "exprStmt" as const,
          expr: lowerer.lowerExpr(a),
          loc: locOf(a),
        })),
        result: value,
        type: t,
        loc,
      };
    }
  }
  if (
    ts.isIdentifier(expr.expression) ||
    (ts.isPropertyAccessExpression(expr.expression) &&
      ts.isIdentifier(expr.expression.name) &&
      (lowerer.isStdlibGlobal(expr.expression.expression, "globalThis") ||
        // `new mod.M()` over an exported `const M = Map` or `const E =
        // TypeError`
        isCollectionOrErrorClass(builtinClassRefOf(lowerer, expr.expression))))
  ) {
    // `import C = N.C; new C()` — the alias's own source-order guards
    // (a no-op for every non-import= binding).
    if (ts.isIdentifier(expr.expression)) fenceEarlyAliasUse(lowerer, expr.expression, expr);
    const identifier = ts.isIdentifier(expr.expression) ? expr.expression : expr.expression.name;
    // `const SD = require("string_decoder").StringDecoder; new SD()`
    // constructs the member, as a named import of it does.
    const symbol = builtinMemberBindingTarget(
      lowerer,
      ts.isIdentifier(identifier) ? lowerer.resolveValueSymbol(identifier) : null,
    );
    if (ts.isIdentifier(identifier) && lowerer.isStdlibGlobal(identifier, "Array")) {
      return lowerArrayConstructor(lowerer, expr, expr.arguments?.nodes ?? []);
    }
    if (isNativeProxyInitializer(lowerer, expr)) return lowerNativeProxy(lowerer, expr);
    // `new Error(msg?)` and its standard subclasses: the
    // runtime-provided classes construct through one libCall — the result
    // TYPE names which builtin, and the message completes to "" exactly
    // like Node's message property default.
    const errInfo = lowerer.builtinErrorInfoOf(symbol);
    // `new DOMException(message?, nameOrOptions?)`: both arguments cross
    // as dyn values (absent → the dyn undefined), and the runtime owns
    // WebIDL's resolution — ToString of the message ("" for undefined),
    // name from a string / an options object's `name` member (with the
    // `cause` own-property record) / "Error" for absent, and the legacy
    // numeric code from the name table.
    if (errInfo && errInfo.def.name === "%DOMException") {
      const args = expr.arguments?.nodes ?? [];
      if (args.length > 2) {
        lowerer.noLowering(`new DOMException with ${args.length} arguments`, expr);
      }
      const toDynArg = (a: ts.Expression | undefined): IrExpr => {
        if (!a) return dynUndefinedExpr(loc);
        const v = lowerer.lowerExpr(a);
        if (v.type.kind === "dyn") return v;
        if (v.kind === "unitLit" || lowerer.dynConvertible(v.type)) {
          return { kind: "dynFrom", value: v, type: DYN, loc };
        }
        lowerer.noLowering(
          `new DOMException with a '${lowerer.fmt(v.type)}' argument`,
          a,
          "message strings and string/options-object names lower (Node ToStrings other values — convert explicitly)",
        );
      };
      const msgArg = toDynArg(args[0]);
      const nameArg = toDynArg(args[1]);
      return {
        kind: "libCall",
        fn: "error.newDom",
        args: [msgArg, nameArg],
        type: { kind: "object", className: "%DOMException" },
        loc,
      };
    }
    // `new Assert(...)` that is not a static instance (assert-instances.ts):
    // the instance would be a run-time value.
    if (isAssertClassNew(lowerer, expr)) {
      lowerer.noLowering(
        "assert.Assert instances used as values",
        expr,
        "bind `new Assert(...)` with literal options to a const and only call methods on it (`const a = new Assert({ diff: 'full' }); a.strictEqual(x, y)`)",
      );
    }
    if (errInfo && errInfo.def.name === "%AssertionError") {
      // new AssertionError(options): Node validates the options object and
      // generates the message from operator, actual and expected.
      const args = expr.arguments?.nodes ?? [];
      if (args.length > 1 || args.some(ts.isSpreadElement)) {
        lowerer.noLowering(`new AssertionError with this argument list`, expr);
      }
      return {
        kind: "libCall",
        fn: "assert.errorNew",
        args: [args[0] ? lowerer.lowerExprExpecting(args[0], DYN) : dynUndefinedExpr(loc)],
        type: { kind: "object", className: "%AssertionError" },
        loc,
      };
    }
    if (errInfo && errInfo.def.name === "%SuppressedError") {
      const args = expr.arguments?.nodes ?? [];
      if (args.length > 3 || args.some(ts.isSpreadElement)) {
        lowerer.noLowering(`new SuppressedError with this argument list`, expr);
      }
      return {
        kind: "libCall",
        fn: "error.newSuppressed",
        args: [0, 1, 2].map((index) =>
          args[index] ? lowerer.lowerExprExpecting(args[index], DYN) : dynUndefinedExpr(loc),
        ),
        type: { kind: "object", className: "%SuppressedError" },
        loc,
      };
    }
    if (errInfo && errInfo.def.name === "%AggregateError") {
      const args = expr.arguments?.nodes ?? [];
      if (args.length > 3 || args.some(ts.isSpreadElement)) {
        lowerer.noLowering(`new AggregateError with this argument list`, expr);
      }
      const errors = args[0] ? lowerer.lowerExprExpecting(args[0], DYN) : dynUndefinedExpr(loc);
      return {
        kind: "call",
        callee: aggregateErrorConstructor(lowerer, loc),
        args: [errors, ...lowerer.errorConstructorArgs(args.slice(1), loc, expr)],
        type: { kind: "object", className: "%AggregateError" },
        loc,
      };
    }
    if (errInfo) {
      const args = lowerer.errorConstructorArgs(expr.arguments?.nodes ?? [], loc, expr);
      return builtinErrorNew(errInfo.def.name, args, loc);
    }
    // `new EventEmitter()`: the runtime-provided emitter constructs
    // through one libCall. Zero arguments — the options bag
    // (@types/node's captureRejections) has no lowering.
    if (isEventEmitterAsyncResourceSymbol(lowerer, symbol))
      return lowerEventEmitterAsyncResourceConstruction(lowerer, expr, loc);
    const emitterInfo = lowerer.builtinEmitterInfoOf(symbol);
    if (emitterInfo) {
      if ((expr.arguments?.nodes ?? []).length > 0) {
        lowerer.unsupported(
          "SC1090",
          expr.arguments!.nodes[0]!,
          "EventEmitter constructor options ('captureRejections')",
        );
      }
      return {
        kind: "libCall",
        fn: "emitter.new",
        args: [],
        type: { kind: "object", className: RUNTIME_EMITTER_CLASS },
        loc,
      };
    }
    // `new Readable({...})` and the other stream classes: the options
    // object parses structurally in the stream spoke.
    const fsStream = fsStreamClassOf(lowerer, symbol);
    if (fsStream) return lowerFsStreamNew(lowerer, expr, fsStream);
    const streamInfo = builtinStreamInfoOf(lowerer, symbol);
    if (streamInfo) return lowerStreamNew(lowerer, expr, streamInfo);
    const zlibMode = zlibStreamModeOf(lowerer, symbol);
    if (zlibMode !== null) {
      const what = `new zlib.${zlibClassName(zlibMode)}`;
      return lowerZlibStreamNew(lowerer, expr.arguments?.nodes ?? [], zlibMode, what, expr, loc);
    }
    // `new URL(input)`: the WHATWG URL class (stdlib/@types provenance —
    // a user's own `class URL` resolves through classBySymbol below).
    // Invalid input or base throws a catchable TypeError ("Invalid URL").
    // `new RegExp(pattern, flags?)`: runtime construction over the same
    // libregexp engine the literals ride. The pattern compiles EAGERLY,
    // so bad input throws Node's catchable SyntaxError at construction.
    // Checked arguments retain native regexes and perform runtime coercion.
    if (symbol && ts.symbolName(symbol) === "RegExp" && lowerer.isStdlibSymbol(symbol)) {
      return lowerRegExpConstruction(lowerer, expr, expr.arguments?.nodes ?? [], loc, "new RegExp");
    }
    if (symbol && ts.symbolName(symbol) === "URL" && lowerer.isStdlibSymbol(symbol)) {
      return lowerUrlNew(lowerer, expr);
    }
    // `new URLSearchParams(init?)`: the WHATWG list (stdlib provenance —
    // see lowerSearchParamsNew for the lowered init shapes).
    if (symbol && ts.symbolName(symbol) === "URLSearchParams" && lowerer.isStdlibSymbol(symbol)) {
      return lowerSearchParamsNew(lowerer, expr, loc);
    }
    // Date's read-only value slice: store the constructor's TimeClip'd
    // epoch milliseconds as the scalar date kind. That is sufficient
    // for every getter and toISOString; identity and setters stay
    // fenced, so copying the scalar cannot create an observable lie.
    if (symbol && ts.symbolName(symbol) === "Date" && lowerer.isStdlibSymbol(symbol)) {
      const args = expr.arguments?.nodes ?? [];
      if (args.some(ts.isSpreadElement)) {
        lowerer.noLowering(
          `new Date with spread arguments`,
          expr,
          "new Date(), new Date(milliseconds), new Date(dateString), and new Date(year, monthIndex, ...) with listed arguments are supported",
          symbol,
        );
      }
      // new Date(year, monthIndex[, date[, hours[, minutes[, seconds[, ms]]]]]):
      // local-time fields, converted to UTC in the host zone at run time.
      // JavaScript callers pass their arguments to the runtime's ToNumber
      // (in order, exactly the constructor's coercions); typed callers
      // pass numbers, completed with the spec's defaults (date 1, time
      // parts 0) for the seven-f64 ABI.
      if (args.length > 1) {
        if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
          return {
            kind: "libCall",
            fn: "date.nativeNewFields",
            args: [
              {
                kind: "dynArrLit",
                elems: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
                type: DYN,
                loc,
              },
            ],
            type: DYN,
            loc,
          };
        }
        if (args.length > 7) {
          lowerer.noLowering(`new Date with ${args.length} arguments`, expr, undefined, symbol);
        }
        const defaults = [0, 0, 1, 0, 0, 0, 0];
        const fields: IrExpr[] = [];
        for (let i = 0; i < 7; i++) {
          const arg = args[i];
          fields.push(
            arg !== undefined
              ? lowerer.lowerExprExpecting(arg, F64)
              : { kind: "numLit", value: defaults[i]!, type: F64, loc },
          );
        }
        return { kind: "libCall", fn: "date.newLocal", args: fields, type: DATE_T, loc };
      }
      if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
        return {
          kind: "libCall",
          // One argument: a string parses with the full date parser.
          fn: args.length === 1 ? "date.nativeNewValue" : "date.nativeNew",
          args: [
            {
              kind: "dynArrLit",
              elems: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
              type: DYN,
              loc,
            },
          ],
          type: DYN,
          loc,
        };
      }
      if (args.length === 0) {
        return { kind: "libCall", fn: "date.newNow", args: [], type: DATE_T, loc };
      }
      const arg = lowerer.lowerExpr(args[0]!);
      if (arg.type.kind === "f64") {
        return { kind: "libCall", fn: "date.newMs", args: [arg], type: DATE_T, loc };
      }
      if (arg.type.kind === "string") {
        return { kind: "libCall", fn: "date.newString", args: [arg], type: DATE_T, loc };
      }
      // new Date(date): a new Date object with the same time value.
      if (arg.type.kind === "date") {
        const time: IrExpr = { kind: "libCall", fn: "date.getTime", args: [arg], type: F64, loc };
        return { kind: "libCall", fn: "date.newMs", args: [time], type: DATE_T, loc };
      }
      // A union of numbers, strings and Dates selects the constructor's
      // own path per arm: a Date copies its time value, a string parses,
      // and a number is TimeClip'd. The value is bound once, so the tag
      // tests read the same stored value. Other unions (an undefined arm,
      // a class arm) keep the runtime constructor below.
      if (arg.type.kind === "union") {
        const unionType = arg.type;
        const arms = lowerer.unions.get(unionType.unionId)?.arms ?? [];
        if (
          arms.length > 0 &&
          arms.every((arm) => arm.kind === "f64" || arm.kind === "string" || arm.kind === "date")
        ) {
          const stmts: IrStmt[] = [];
          let value = arg;
          if (value.kind !== "varRef") {
            const local = lowerer.declareHiddenLocal("%dateArg", unionType);
            stmts.push({ kind: "varDecl", localId: local.id, init: arg, loc });
            value = varRef(local.id, unionType, loc);
          }
          const construct = (arm: IrType, tag: number): IrExpr => {
            const narrowed: IrExpr = {
              kind: "unionNarrow",
              unionId: unionType.unionId,
              tag,
              value,
              type: arm,
              loc,
            };
            if (arm.kind === "date") {
              const time: IrExpr = {
                kind: "libCall",
                fn: "date.getTime",
                args: [narrowed],
                type: F64,
                loc,
              };
              return { kind: "libCall", fn: "date.newMs", args: [time], type: DATE_T, loc };
            }
            return {
              kind: "libCall",
              fn: arm.kind === "string" ? "date.newString" : "date.newMs",
              args: [narrowed],
              type: DATE_T,
              loc,
            };
          };
          let result = construct(arms[arms.length - 1]!, arms.length - 1);
          for (let i = arms.length - 2; i >= 0; i--) {
            result = {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId: unionType.unionId,
                tag: i,
                negated: false,
                value,
                type: BOOL,
                loc,
              },
              then: construct(arms[i]!, i),
              else_: result,
              type: DATE_T,
              loc,
            };
          }
          return stmts.length === 0
            ? result
            : { kind: "seqExpr", stmts, result, type: DATE_T, loc };
        }
      }
      // A union the per-arm paths do not cover (`Date | string | number`
      // beside an undefined or class arm) or a checked-dynamic value: the
      // runtime's constructor reads a Date's time value, parses a string
      // and converts anything else to a primitive and a number.
      if (
        (arg.type.kind === "union" || arg.type.kind === "dyn") &&
        lowerer.dynConvertible(arg.type)
      ) {
        const value: IrExpr = {
          kind: "libCall",
          fn: "date.nativeNewValue",
          args: [
            {
              kind: "dynArrLit",
              elems: [lowerer.coerceToExpected(arg, DYN)],
              type: DYN,
              loc,
            },
          ],
          type: DYN,
          loc,
        };
        return { kind: "libCall", fn: "date.checkedValue", args: [value], type: DATE_T, loc };
      }
      lowerer.noLowering(
        `new Date of '${lowerer.fmt(arg.type)}' values`,
        args[0]!,
        "pass milliseconds, a date string, or another Date value",
        symbol,
      );
    }
    // `new StringDecoder(encoding?)` (node:string_decoder): the decoder
    // is a two-field record — the CANONICAL encoding name (exactly what
    // `.encoding` answers in Node) and the packed-f64 pending state
    // starting at 0 (nothing buffered). A literal Buffer encoding folds
    // its alias at compile time; any other encoding argument is
    // normalized at run time (Node's normalizeEncoding, which throws
    // ERR_UNKNOWN_ENCODING for an unknown name). An encoding that may not
    // be a string takes strdec.encodingValue, which formats the error
    // with %s. Omitted means utf8, Node's default.
    if (symbol && ts.symbolName(symbol) === "StringDecoder" && lowerer.isStdlibSymbol(symbol)) {
      const args = expr.arguments?.nodes ?? [];
      if (args.length > 1) {
        lowerer.noLowering("new StringDecoder with 2 arguments", expr, undefined, symbol);
      }
      const encNode = args[0];
      const encT = encNode ? lowerer.typeOf(encNode) : undefined;
      const encName = !encNode
        ? "utf8"
        : encT!.isStringLiteralType()
          ? knownBufEncoding(encT!.value)
          : undefined;
      const textual = (type: ts.Type): boolean =>
        type.isUnionType()
          ? ts.constituentTypes(type).every(textual)
          : (type.flags &
              (ts.TypeFlags.StringLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !==
            0;
      const encoding: IrExpr =
        encName !== undefined
          ? { kind: "strLit", value: encName, type: STRING, loc }
          : {
              kind: "libCall",
              fn: textual(encT!) ? "strdec.encoding" : "strdec.encodingValue",
              args: [lowerer.lowerExprExpecting(encNode!, DYN)],
              type: STRING,
              loc,
            };
      const decT = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (decT?.kind !== "record") lowerer.badType(expr, lowerer.typeOf(expr));
      return {
        kind: "recordLit",
        fields: [
          { name: "%enc", value: encoding },
          { name: "%pending", value: { kind: "numLit", value: 0, type: F64, loc } },
        ],
        type: decT,
        loc,
      };
    }
    const codec = symbol ? ts.symbolName(symbol) : undefined;
    if (
      symbol &&
      (codec === "TextDecoder" || codec === "TextEncoder") &&
      lowerer.isStdlibSymbol(symbol)
    ) {
      return lowerTextCodecNew(lowerer, expr, codec);
    }
    // `new Uint8Array(...)` / `new Uint32Array(...)` / `new
    // Float32Array(...)` / `new Float64Array(...)`: the typed-array
    // constructors with a runtime representation (stdlib provenance — see lowerBytesNew for the
    // lowered argument shapes; a user's own class with one of the names
    // resolves through classBySymbol below).
    const bytesNew = lowerer.lowerBytesNew(expr, symbol);
    if (bytesNew) return bytesNew;
    const info =
      (symbol ? lowerer.classBySymbol.get(symbol) : undefined) ??
      // `const C = require('./x'); new C()` over `module.exports =
      // class {…}`: the binding aliases the expression's own symbol —
      // the declaration story, collected on demand.
      propertyAssignedClassInfoOf(lowerer, symbol) ??
      // `const Made = mixin(Base); new Made()`: the binding pins the
      // call's instantiation, whose constructor is the one the mixin body
      // declares. The class VALUE in the binding is that instantiation's
      // class object, so constructing through the binding's static type
      // (the syntactic class expression, a different class) would ask for
      // a constructor the value does not hold.
      mixinResultBindingClassOf(lowerer, symbol) ??
      undefined;
    // A rebindable decorated name constructs through its VALUE (the
    // classval-typed path below — newValue through the decoration
    // result's construct thunk), never the declaration directly.
    if (info && !info.localClass && info.classDecorators?.valueGlobalId === undefined) {
      return lowerProgramClassNew(lowerer, expr, info, loc);
    }
    // `new Map<K, V>()`: the lib Map constructor. The SEEDED forms: an
    // entries ARRAY LITERAL of PAIR LITERALS at the construction site
    // (`new Map([[k, v], ...])`) — each pair's key/value lower as
    // ordinary K/V-typed expressions and the backend set()s them in
    // order, so the tuple array never exists as a value — and a
    // `[K, V][]`-typed tuple-array VALUE (lowerMapSeedNew: a
    // construct-and-set loop, pairs in array order, duplicates
    // overwrite). Matching Maps copy their entries; nullish seeds make
    // empty Maps. General iterable seeds retain a fence. Unsupported key/value
    // types get their half named specifically instead of the component
    // fence (SC2009, which names Map slots at value positions elsewhere).
    // Both Array() and new Array() share the elements/count lowering.
    if (symbol !== null && ts.symbolName(symbol) === "Object" && lowerer.isStdlibSymbol(symbol)) {
      const object = lowerObjectConstructor(lowerer, expr.arguments?.nodes ?? [], loc);
      if (object) return object;
    }
    if (symbol !== null && ts.symbolName(symbol) === "Array" && lowerer.isStdlibSymbol(symbol)) {
      return lowerArrayConstructor(lowerer, expr, expr.arguments?.nodes ?? []);
    }
    // A const alias (`const M = Map`) constructs the same Map.
    if (ts.isIdentifier(identifier) && lowerer.isStdlibGlobal(identifier, "Map")) {
      const seedArg = (expr.arguments?.nodes.length ?? 0) === 1 ? expr.arguments!.nodes[0]! : null;
      const isPairLit = (el: ts.Expression): el is ts.ArrayLiteralExpression =>
        ts.isArrayLiteralExpression(el) &&
        el.elements.nodes.length === 2 &&
        !el.elements.nodes.some(ts.isSpreadElement);
      const entriesLit =
        seedArg && ts.isArrayLiteralExpression(seedArg) && seedArg.elements.nodes.every(isPairLit)
          ? seedArg.elements.nodes.filter(isPairLit)
          : null;
      let tsType = lowerer.typeOf(expr);
      let mapped = lowerer.mapTypeOf(tsType);
      if (mapped === null && isJsSourceFile(ts.getSourceFileOfNode(expr)))
        mapped = lowerer.irTypeOf(expr);
      const fieldType = assignedThisFieldType(lowerer, expr);
      if (mapped?.kind !== "map" && fieldType?.kind === "map") mapped = fieldType;
      // A fresh map built from pair literals can use its destination's
      // layout directly. Inference may otherwise split record values
      // into incompatible shapes (for example a nullable field), even
      // though every seed fits the declared value type. Existing map or
      // tuple-array values retain their own representation.
      let parent = expr.parent;
      while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
      // `satisfies` checks a view but retains the expression's own type.
      const contextualSeed =
        !ts.isSatisfiesExpression(parent) &&
        (expr.typeArguments?.nodes.length ?? 0) === 0 &&
        (entriesLit !== null || (expr.arguments?.nodes.length ?? 0) === 0);
      // JavaScript's `new Map()` has no type-argument syntax: the no-arg
      // constructor overload pins Map<any, any> whatever the JSDoc says
      // (`@type` on the declaration types the VARIABLE, not this
      // expression). The CONTEXTUAL type carries the annotation — adopt
      // it when it is a supported map. TS type arguments keep winning:
      // their expression type already maps.
      const inferred = initializedCollectionType(lowerer, expr);
      if (inferred) {
        tsType = inferred;
        mapped = lowerer.mapTypeOf(inferred);
      } else if (mapped?.kind !== "map" || contextualSeed) {
        const ctx = lowerer.checker.getContextualType(expr);
        const ctxMap = ctx ? contextualMapLayout(lowerer, ctx) : null;
        if (ctx && ctxMap !== null) {
          tsType = ctx;
          mapped = ctxMap;
        }
      }
      // A JavaScript source's pair-literal seed whose entries do not all
      // match the slot tsc inferred: `new Map([["a", xs], ["b", ys]])`
      // takes V from the FIRST entry, and with checkJs off the later
      // entries are type errors the checker reports nowhere. Node stores
      // each entry's own value, so the map's slot really holds whatever
      // the entries hold: type that slot checked-dynamic (`unknown`)
      // instead of refusing the first entry whose conversion has no
      // layout mapping. A typed seed (type arguments, a contextual map
      // layout) keeps its declared layout.
      if (
        entriesLit !== null &&
        mapped?.kind === "map" &&
        (expr.typeArguments?.nodes.length ?? 0) === 0 &&
        isJsSourceFile(ts.getSourceFileOfNode(expr))
      ) {
        const contextual = lowerer.checker.getContextualType(expr);
        if (contextual === undefined || contextualMapLayout(lowerer, contextual) === null) {
          const slotTypeOf = (node: ts.Expression): IrType | null =>
            lowerer.mapTypeOf(lowerer.typeOf(node));
          const disagrees = (index: 0 | 1, slot: IrType): boolean =>
            entriesLit.some((pair) => {
              const type = slotTypeOf(pair.elements.nodes[index]!);
              return type === null || !typeEquals(type, slot);
            });
          const key = disagrees(0, mapped.key) ? DYN : mapped.key;
          const value = disagrees(1, mapped.value) ? DYN : mapped.value;
          if (key.kind === "dyn" || value.kind === "dyn") mapped = { kind: "map", key, value };
        }
      }
      // `new Map(source)` the checker types `Map<any, any>` because the
      // source's checker type joins an untyped `new Map()` with a typed map
      // (a union of map types): the copy takes the layout the source value
      // actually has.
      if (
        seedArg &&
        !entriesLit &&
        mapped?.kind === "map" &&
        mapped.key.kind === "dyn" &&
        mapped.value.kind === "dyn" &&
        (expr.typeArguments?.nodes.length ?? 0) === 0 &&
        !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        lowerer.mapTypeOf(lowerer.typeOf(seedArg))?.kind === "union"
      ) {
        const source = lowerer.lowerExpr(seedArg);
        if (
          source.type.kind === "map" &&
          source.type.key.kind !== "dyn" &&
          source.type.value.kind !== "dyn"
        ) {
          const copied = mapFromSeedValue(lowerer, source, source.type);
          if (copied) return copied;
        }
        lowerer.noLowering(
          "new Map(entries)",
          expr,
          "a source whose map layouts differ (give the empty `new Map()` its type arguments)",
        );
      }
      // A JavaScript seed literal whose spreads the checker cannot type per
      // entry (see jsSpreadSeedSlots): the inferred Map slots are a guess,
      // and Node stores every entry's own key and value. Only an
      // ANNOTATED map keeps its declared layout — explicit type arguments,
      // a JSDoc collection type, or a contextual map type.
      if (
        seedArg &&
        !entriesLit &&
        mapped?.kind === "map" &&
        (expr.typeArguments?.nodes.length ?? 0) === 0 &&
        isJsSourceFile(ts.getSourceFileOfNode(expr))
      ) {
        const contextual = lowerer.checker.getContextualType(expr);
        const declared =
          inferred !== null ||
          (contextual !== undefined && contextualMapLayout(lowerer, contextual) !== null);
        if (!declared) {
          const slots = jsSpreadSeedSlots(lowerer, seedArg, mapped);
          if (slots) mapped = { kind: "map", key: slots.key, value: slots.value };
        }
      }
      // A JavaScript source that patches Map.prototype makes the
      // constructor's `set` lookup observable, for a pair-literal seed too
      // (which otherwise takes the destination's bulk layout). A
      // statically typed destination lowers the seed in lowerMapSeedNew;
      // with no static map type build the checked-dynamic map directly.
      if (
        seedArg &&
        isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        jsSourcePatchesCollectionPrototype(lowerer, expr, "Map")
      ) {
        if (mapped?.kind === "map") {
          const patched = lowerMapSeedNew(lowerer, seedArg, mapped);
          if (patched) return patched;
        } else if (mapped === null) {
          return {
            kind: "libCall",
            fn: "dyn.collectionConstruct",
            args: [strLit("Map", loc), lowerer.lowerExprExpecting(seedArg, DYN)],
            type: DYN,
            loc,
          };
        }
      }
      if (seedArg && !entriesLit && mapped?.kind === "map") {
        const seeded = lowerMapSeedNew(lowerer, seedArg, mapped);
        if (seeded) return seeded;
      }
      if ((expr.arguments?.nodes.length ?? 0) > 0 && !entriesLit) {
        lowerer.noLowering(
          "new Map(entries)",
          expr,
          "supported seeds: an array literal of [key, value] pair literals, or a " +
            "[K, V][]-typed tuple-array value, a matching collection or collection iterator, or null/undefined",
        );
      }
      if (mapped?.kind === "map") {
        if (!entriesLit) return { kind: "mapNew", type: mapped, loc };
        const seed = entriesLit.map((pair) => ({
          key: lowerer.lowerCollectionKey(pair.elements.nodes[0]!, mapped.key),
          value:
            mapped.value.kind === "dyn"
              ? lowerer.lowerCollectionKey(pair.elements.nodes[1]!, mapped.value)
              : lowerer.lowerExprExpecting(pair.elements.nodes[1]!, mapped.value),
        }));
        return { kind: "mapNew", seed, type: mapped, loc };
      }
      const targs = lowerer.checker.getTypeArguments(tsType as ts.TypeReference);
      // JAVASCRIPT `new Map()` whose arguments never resolved past
      // Map<any, any> (no annotation, no contextual type, no seed): the
      // The VALUE lowers as an opaque dyn object
      // (identity and truthiness are real), and every reached METHOD use
      // meets its own per-site fence at runtime. The formatter's
      // config-cache shape: module init constructs the caches
      // unconditionally; the format path never touches them. TypeScript
      // keeps the compile fence.
      if (
        isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        (expr.arguments?.nodes.length ?? 0) === 0 &&
        targs.length > 0 &&
        targs.every((t) => (t.flags & ts.TypeFlags.Any) !== 0)
      ) {
        return { kind: "dynObjLit", type: DYN, loc };
      }
      const keyIr = targs[0] ? lowerer.mapTypeOf(targs[0]) : null;
      if (
        targs[0] &&
        (!keyIr ||
          !isSupportedMapKey(
            keyIr,
            keyIr.kind === "union" ? lowerer.unions.get(keyIr.unionId)?.arms : undefined,
          ))
      ) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `Map keys of type '${lowerer.checker.typeToString(targs[0])}' ` +
            `(Map keys must be numbers, strings, booleans, bigints, identity references, or supported unions)`,
        );
      }
      if (targs[1]) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `Map values of type '${lowerer.checker.typeToString(targs[1])}' ` +
            `(Map values must be number, string, boolean, records, class instances, functions, ` +
            `typed arrays, arrays, promises, Dates, Maps, Sets, or supported unions and checked values)`,
        );
      }
      lowerer.badType(expr, tsType);
    }
    // Weak containers share checked native key identities and lifetime hooks.
    if (
      ((symbol !== null && ts.symbolName(symbol) === "WeakMap") ||
        (symbol !== null && ts.symbolName(symbol) === "WeakSet")) &&
      lowerer.isStdlibSymbol(symbol)
    ) {
      const args = expr.arguments?.nodes ?? [];
      if (args.length > 1 || args.some(ts.isSpreadElement)) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `${ts.symbolName(symbol)} construction with surplus or spread arguments`,
        );
      }
      // The keys of the entries an iterable seeds are checked values.
      if (args[0]) lowerer.noteWeakKey(DYN);

      return {
        kind: "libCall",
        fn: ts.symbolName(symbol) === "WeakMap" ? "weakMap.new" : "weakSet.new",
        args: [args[0] ? lowerer.lowerExprExpecting(args[0], DYN) : dynUndefinedExpr(loc)],
        type: DYN,
        loc,
      };
    }
    // A FinalizationRegistry construction: register and unregister keep
    // their bookkeeping, and the cleanup callback never runs, which
    // ECMAScript allows (scr_finalization_registry_new).
    if (
      symbol !== null &&
      ts.symbolName(symbol) === "FinalizationRegistry" &&
      lowerer.isStdlibSymbol(symbol)
    ) {
      const args = expr.arguments?.nodes ?? [];
      if (args.some(ts.isSpreadElement)) {
        lowerer.unsupported(
          "SC1090",
          expr,
          "FinalizationRegistry construction with spread arguments",
        );
      }
      const cleanup = args[0] ? lowerer.lowerExprExpecting(args[0], DYN) : dynUndefinedExpr(loc);
      const surplus = args.slice(1).map((arg) => lowerer.lowerExpr(arg));
      const created: IrExpr = {
        kind: "libCall",
        fn: "finalizationRegistry.new",
        args: [cleanup],
        type: DYN,
        loc,
      };
      if (surplus.length === 0) return created;
      // Surplus arguments evaluate after the cleanup argument and are ignored.
      const local = lowerer.declareHiddenLocal("%finalizationCleanup", DYN);
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: local.id, init: cleanup, loc },
          ...surplus.map((value): IrStmt => ({ kind: "exprStmt", expr: value, loc })),
        ],
        result: { ...created, args: [varRef(local.id, DYN, loc)] },
        type: DYN,
        loc,
      };
    }
    // A WeakRef construction: the reference keeps its target alive, so
    // deref() answers it (scr_weak_ref_new). An invalid target throws the
    // runtime's TypeError after every argument has run.
    if (symbol !== null && ts.symbolName(symbol) === "WeakRef" && lowerer.isStdlibSymbol(symbol)) {
      const args = expr.arguments?.nodes ?? [];
      if (args.some(ts.isSpreadElement)) {
        lowerer.unsupported("SC1090", expr, "WeakRef construction with spread arguments");
      }
      const target = args[0] ? lowerer.lowerExprExpecting(args[0], DYN) : dynUndefinedExpr(loc);
      const surplus = args.slice(1).map((arg) => lowerer.lowerExpr(arg));
      const created: IrExpr = {
        kind: "libCall",
        fn: "weakRef.new",
        args: [target],
        type: DYN,
        loc,
      };
      if (surplus.length === 0) return created;
      // Surplus arguments evaluate after the target and are ignored.
      const local = lowerer.declareHiddenLocal("%weakRefTarget", DYN);
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: local.id, init: target, loc },
          ...surplus.map((value): IrStmt => ({ kind: "exprStmt", expr: value, loc })),
        ],
        result: { ...created, args: [varRef(local.id, DYN, loc)] },
        type: DYN,
        loc,
      };
    }
    // `new Set<T>()`: construct + bulk add from supported values,
    // including live collection cursors. Duplicates collapse in insertion order.
    if (ts.isIdentifier(identifier) && lowerer.isStdlibGlobal(identifier, "Set")) {
      const inferred = initializedCollectionType(lowerer, expr);
      const tsType = inferred ?? lowerer.typeOf(expr);
      let mapped = lowerer.mapTypeOf(tsType);
      const fieldType = assignedThisFieldType(lowerer, expr);
      if (mapped?.kind !== "set" && fieldType?.kind === "set") mapped = fieldType;
      if (mapped?.kind === "set" && (expr.arguments?.nodes.length ?? 0) === 1) {
        const seeded = lowerSetSeedNew(lowerer, expr.arguments!.nodes[0]!, mapped);
        if (seeded) return seeded;
      }
      if (
        !mapped &&
        isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        (expr.arguments?.nodes.length ?? 0) <= 1 &&
        !expr.arguments?.nodes.some(ts.isSpreadElement)
      ) {
        // With a seed the constructor reads `add` off the new set and steps
        // the iterable, so a program's own Set.prototype.add runs per
        // element and a throwing one closes the iterator. The no-argument
        // form reads nothing, and a program that never patches the
        // prototype cannot observe the bulk native path.
        const seed = expr.arguments?.nodes[0];
        const patched = !!seed && jsSourcePatchesSetPrototype(lowerer, expr);
        const seedIr = seed ? lowerer.lowerExprExpecting(seed, DYN) : dynUndefinedExpr(loc);
        return {
          kind: "libCall",
          fn: patched ? "dyn.collectionConstruct" : "dyn.nativeSetNew",
          args: patched ? [strLit("Set", loc), seedIr] : [seedIr],
          type: DYN,
          loc,
        };
      }
      if ((expr.arguments?.nodes.length ?? 0) > 0) {
        lowerer.noLowering(
          "new Set(values)",
          expr,
          "construct the Set empty and add() each value — only nullish values or a matching Set, collection iterator, string, array, or fixed tuple of " +
            "supported key values seeds a Set",
        );
      }
      if (mapped?.kind === "set") return { kind: "setNew", type: mapped, loc };
      const targs = lowerer.checker.getTypeArguments(tsType as ts.TypeReference);
      if (targs[0]) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `Set elements of type '${lowerer.checker.typeToString(targs[0])}' ` +
            `(Set elements must be numbers, strings, booleans, bigints, identity references, or supported unions)`,
        );
      }
      lowerer.badType(expr, tsType);
    }
    // `new AsyncLocalStorage()` (node:async_hooks): a fresh store id —
    // an f64 handle (type-mapper.ts), the Channel story. The options form
    // ({ defaultValue, name }) passes the options object as a dyn value.
    if (
      symbol !== null &&
      ts.symbolName(symbol) === "AsyncLocalStorage" &&
      lowerer.isStdlibSymbol(symbol)
    ) {
      const options = expr.arguments?.nodes[0];
      if (options === undefined)
        return { kind: "libCall", fn: "als.new", args: [], type: F64, loc };
      return {
        kind: "libCall",
        fn: "als.newOptions",
        args: [lowerAsyncLocalStorageOptions(lowerer, options)],
        type: F64,
        loc,
      };
    }
    // `new AsyncResource(type[, opts])` (node:async_hooks): an f64 handle
    // into the runtime's resource registry — the ambient class's constant
    // options checks (type string, triggerAsyncId, requireManualDestroy)
    // run in the runtime, which reads the options object as JavaScript does.
    if (
      symbol !== null &&
      ts.symbolName(symbol) === "AsyncResource" &&
      lowerer.isStdlibSymbol(symbol)
    ) {
      return lowerAsyncResourceConstruction(lowerer, expr, loc);
    }
    // `new Promise<T>((resolve) => ...)`: the ambient Promise constructor.
    if (symbol !== null && ts.symbolName(symbol) === "Promise" && lowerer.isStdlibSymbol(symbol)) {
      const type = lowerer.irTypeOf(expr);
      if (type.kind !== "promise") lowerer.badType(expr, lowerer.typeOf(expr));
      const args = expr.arguments?.nodes ?? [];
      if (args.length !== 1) {
        lowerer.unsupported("SC1090", expr, "Promise construction without an executor");
      }
      // `new Promise(setImmediate)` (the Node-suite early-exit shape):
      // the executor IS the stdlib setImmediate, so resolve rides the
      // immediate queue — a dedicated runtime constructor arms an
      // immediate that fulfills with the undefined dyn value.
      {
        const a0 = args[0]!;
        if (ts.isIdentifier(a0) && a0.text === "setImmediate") {
          const sym = lowerer.checker.getSymbolAtLocation(a0);
          const decls = sym ? sym.declarations : [];
          if (
            decls.length > 0 &&
            decls.every((d) => lowerer.isStdlibFile(ts.getSourceFileOfNode(d)))
          ) {
            // The settled value is the undefined dyn value — the result
            // is promise<dyn> whatever T the checker inferred for the
            // unusual executor (Promise<unknown> in the suite's shape).
            return {
              kind: "libCall",
              fn: "timers.immediatePromise",
              args: [],
              type: { kind: "promise", inner: DYN },
              loc,
            };
          }
        }
      }
      // Executors bind resolve alone or (resolve, reject): reject is a
      // real closure rejecting the promise with an Error reason (the
      // ambient override pins `reason: Error` — rejection payloads share
      // the thrown-value representation, and the OBJ kind keeps
      // catch-side instanceof and the uncaught printer working). A
      // checked-dynamic promise has no typed payload to protect: its
      // reason is whatever the program rejected with, so its reject
      // closure carries the dyn value (the override types the reason
      // `unknown` for exactly that tier). First settle wins, exactly JS:
      // reject-after-resolve and double-reject are no-ops, and an
      // executor throw after any settle is swallowed.
      // A typed promise whose resolve function is given a value with a
      // promise arm: the executor's resolve parameter reads as the function
      // that adopts that arm at those uses (promise-resolution.ts).
      const adopting = adoptingResolveType(lowerer, expr, type.inner);
      let executor: IrExpr;
      if (adopting === null) {
        executor = lowerer.lowerExpr(args[0]!);
      } else {
        const outer = lowerer.adoptingResolves.get(adopting.parameter);
        lowerer.adoptingResolves.set(adopting.parameter, adopting.resolve);
        try {
          executor = lowerer.lowerExpr(args[0]!);
        } finally {
          if (outer === undefined) lowerer.adoptingResolves.delete(adopting.parameter);
          else lowerer.adoptingResolves.set(adopting.parameter, outer);
        }
      }
      if (executor.type.kind !== "func") lowerer.badType(args[0]!, lowerer.typeOf(args[0]!));
      executor = adaptPromiseExecutor(lowerer, executor, type.inner, loc) ?? executor;
      if (executor.type.kind !== "func") lowerer.badType(args[0]!, lowerer.typeOf(args[0]!));
      if (executor.type.params.length > 1) {
        const rj = executor.type.params[1]!;
        const param = rj.kind === "func" && rj.params.length === 1 ? rj.params[0]! : null;
        const errorPinned =
          param !== null && param.kind === "object" && param.className === "%Error";
        const dynPinned = param !== null && param.kind === "dyn" && type.inner.kind === "dyn";
        if (
          executor.type.params.length > 2 ||
          rj.kind !== "func" ||
          rj.ret.kind !== "void" ||
          (!errorPinned && !dynPinned)
        ) {
          // A non-contextually-typed executor VALUE whose second param
          // isn't the pinned (reason: Error) => void shape (or the dyn
          // reason of a checked-dynamic promise).
          lowerer.unsupported(
            "SC1090",
            args[0]!,
            "Promise executors whose reject parameter is not '(reason: Error) => void'",
          );
        }
      }
      // The resolve function of a promise of a checked-dynamic value runs
      // the promise resolution procedure unless the static types prove
      // that every value it is given fulfils plainly.
      if (
        type.inner.kind === "dyn" &&
        executor.type.params.length > 0 &&
        !executorResolvesPlainly(lowerer, args[0]!)
      )
        return { kind: "newPromise", executor, resolves: true, type, loc };
      // A typed promise whose resolve function adopts a promise arm: both
      // resolving functions end with the adoption.
      if (adopting !== null && executor.type.params.length > 0)
        return { kind: "newPromise", executor, resolves: true, type, loc };
      return { kind: "newPromise", executor, type, loc };
    }
    // The lib fence's CONSTRUCTOR chokepoint: `new` of any other
    // stdlib-declared constructor (Date, WeakMap, Proxy,
    // ArrayBuffer, RegExp, ... — and @types/node's URL, AbortController,
    // TextEncoder, ...) typechecks and reports SC2020 here. The named
    // families carry pointed hints: each states WHY no honest static
    // lowering exists (or what to use instead).
    // `new BigInt64Array(...)` / `new BigUint64Array(...)` are exempt where
    // the checked-dynamic tier exists: the typed IR has no BigInt element
    // kind, so these construct through the typed-array constructor VALUE
    // (the checked-construction fallback below, whose runtime build reads and
    // stores BigInt elements). Static code keeps the refusal.
    const bigintBytesCtor =
      ts.isIdentifier(identifier) &&
      symbol != null &&
      BIGINT_BYTES_NAMES.has(ts.symbolName(symbol)) &&
      isJsSourceFile(ts.getSourceFileOfNode(expr));
    // A global class whose value constructs in a JavaScript source
    // (MessageChannel; node-value-reads.ts) is not fenced here: the callee
    // reads as that constructor and the checked-dynamic construction below
    // runs it.
    const constructibleGlobal =
      ts.isIdentifier(identifier) &&
      isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
      isConstructibleGlobalClass(identifier.text) &&
      lowerer.isStdlibGlobal(identifier, identifier.text);
    if (!bigintBytesCtor && !constructibleGlobal && lowerer.isStdlibSymbol(symbol ?? undefined)) {
      const ctorHints: Record<string, string | undefined> = {
        RegExp: "use a regex literal (/pattern/flags) — constructed regexes have no lowering",
        String:
          "boxed wrapper objects have no lowering — use the string primitive (the box is only distinguishable via typeof/identity, which nothing here can honor)",
        Number: "boxed wrapper objects have no lowering — use the number primitive",
        Boolean: "boxed wrapper objects have no lowering — use the boolean primitive",
        SharedArrayBuffer:
          "no shared-memory threads exist in a compiled program — Uint8Array is the byte storage",
        ArrayBuffer:
          "construct it directly: new ArrayBuffer(byteLength, { maxByteLength }) — a constructor held as a value has no lowering",
        Proxy: "native Proxy construction requires checked-native plain targets and handlers",
        Function:
          "runtime code generation cannot be compiled ahead of time (the eval stance) — write the function",
      };
      lowerer.noLowering(
        `new ${expr.expression.text}`,
        expr,
        ctorHints[
          ts.isIdentifier(expr.expression) ? expr.expression.text : expr.expression.name.text
        ],
        symbol,
      );
    }
  }
  // `new X(...)` through a class VALUE (a classval-typed binding, array
  // element, map read, param): the newValue dispatch through the class
  // object's construct thunk. Arguments complete against the STATIC
  // class's one constructor signature — exact for every value legally
  // in the slot (the classval widening rule pins the ABI). tsc typed
  // the site against the slot's construct signature; a UNION-typed
  // callee (unannotated heterogeneous registries) keeps a pointed
  // fence — annotate the slot with the common constructor type.
  {
    const calleeT = storedClassValueType(lowerer, expr.expression);
    if (calleeT?.kind === "classval") {
      let info = lowerer.classes.get(calleeT.className);
      if (
        !info &&
        ts.isPropertyAccessExpression(expr.expression) &&
        ts.isIdentifier(expr.expression.name)
      ) {
        // A property-assigned class expression not collected yet (this
        // body lowers ahead of the assignment statement — hoisted
        // functions): collect it on demand and retry, keeping the
        // dynamic newValue dispatch below (the runtime field value
        // decides, exactly Node under reassignment-through-aliases).
        propertyAssignedClassInfoOf(
          lowerer,
          lowerer.checker.getSymbolAtLocation(expr.expression.name),
        );
        info = lowerer.classes.get(calleeT.className);
      }
      // The TYPE world names a class the lowering never registered — a
      // fenced class expression, an abstract/deferred declaration: flush
      // its own diagnostics (they tell the real story, unless the flush
      // registers it with dynamic slots) and poison this construction
      // site, never an ICE.
      if (!info) info = lowerer.flushDeferredClass(calleeT.className);
      if (!info) {
        lowerer.unsupported(
          "SC1090",
          expr,
          "constructing through a class value whose class has no lowering (the class declaration itself was rejected — see its own diagnostic)",
        );
      }
      // A classval of a generic FAMILY (`new () => Box<any>` slots): no
      // single constructor ABI exists to complete against. No producer
      // can fill such a slot (family values and widenings both fence),
      // so the construction site is the honest place to name it.
      if (info.generic) {
        lowerer.unsupported(
          "SC1090",
          expr,
          "constructing through a class value of an uninstantiated generic type (annotate the slot with a concrete instantiation — e.g. 'new (v: number) => Box<number>')",
        );
      }
      let callee = lowerer.lowerExpr(expr.expression);
      if (callee.type.kind === "dyn") return lowerCheckedConstructor(lowerer, expr, callee);
      /** The union-typed element read a narrowing check guards, and the
       * check (`%new.callee`) that yields the class value or throws. */
      let narrowedCallee: NarrowedConstructorRead | null = null;
      // An array element read (`new T[0]()` over `[Dog, Animal]`, whose
      // checker type is the common base) keeps the undefined an index past
      // the end reads: the class value is narrowed out with a check, which
      // throws a TypeError for undefined.
      if (callee.type.kind === "union") {
        const arms = lowerer.unions.get(callee.type.unionId)?.arms ?? [];
        const classArms = arms.filter((arm) => arm.kind === "classval");
        if (
          classArms.length === 1 &&
          classArms[0]!.kind === "classval" &&
          classArms[0]!.className === calleeT.className &&
          arms.every((arm) => arm.kind === "classval" || arm.kind === "undefinedT")
        ) {
          const unionT = callee.type;
          const helper = lowerer.narrowedArmHelper(unionT.unionId, calleeT, callee.loc);
          if (helper) {
            const loc = callee.loc;
            const name = `%new.callee:${unionT.unionId}`;
            if (lowerer.liftedFnNamed(name) === undefined) {
              const undefinedTag = lowerer.armTag(unionT.unionId, UNDEFINED_T);
              const value: IrExpr = { kind: "varRef", localId: "value", type: unionT, loc };
              lowerer.liftedFns.push({
                name,
                params: [
                  { localId: "value", name: "value", type: unionT },
                  { localId: "message", name: "message", type: STRING },
                ],
                locals: [
                  { id: "value", name: "value", type: unionT, mutable: false },
                  { id: "message", name: "message", type: STRING, mutable: false },
                ],
                returnType: calleeT,
                body: [
                  ...(undefinedTag >= 0
                    ? [
                        {
                          kind: "if",
                          cond: {
                            kind: "unionIsTag",
                            unionId: unionT.unionId,
                            tag: undefinedTag,
                            negated: false,
                            value,
                            type: BOOL,
                            loc,
                          },
                          then: [
                            {
                              kind: "throw",
                              value: {
                                kind: "libCall",
                                fn: "error.new",
                                args: [{ kind: "varRef", localId: "message", type: STRING, loc }],
                                type: { kind: "object", className: "%TypeError" },
                                loc,
                              },
                              loc,
                            },
                          ],
                          else_: null,
                          loc,
                        } satisfies IrStmt,
                      ]
                    : []),
                  {
                    kind: "return",
                    value: lowerer.checkedNarrowCall(helper, value, calleeT, loc),
                    loc,
                  },
                ],
                loc,
              });
            }
            // JavaScript evaluates the arguments before it checks that the
            // callee constructs, so the check runs at the construction
            // (checkedElementConstruction).
            narrowedCallee = {
              read: callee,
              check: name,
              unionT,
              calleeT,
              message: {
                kind: "strLit",
                value: `${expr.expression.getText()} is not a constructor`,
                type: STRING,
                loc,
              },
            };
            callee = {
              kind: "call",
              callee: name,
              args: [callee, narrowedCallee.message],
              type: calleeT,
              loc,
            };
          }
        }
      }
      if (callee.type.kind !== "classval")
        lowerer.badType(expr.expression, lowerer.typeOf(expr.expression));
      lowerer.noteEdge(classValueConstructor(info.def).fn);
      // Every constructor a value in this slot can dispatch to is a
      // descendant's — mark them reachable like a virtual edge.
      const below = (c: ClassInfo): void => {
        for (const s of c.subclasses) {
          lowerer.noteEdge(classValueConstructor(s.def).fn);
          below(s);
        }
      };
      below(info);
      // EventEmitter and stream class values construct without options
      // only: a slot of either may hold any of those classes, and the
      // direct `new Readable({...})` lowering reads its options at compile
      // time (EventEmitter's options have no lowering at all).
      if (
        (info.builtinStream !== undefined || info.builtinEmitter) &&
        (expr.arguments?.nodes.length ?? 0) > 0
      ) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `EventEmitter and stream class values constructed with options (construct with 'new ${info.def.name.slice(1)}({ ... })' directly)`,
        );
      }
      // A program class whose constructor is the inherited runtime one
      // takes no arguments through its class value either.
      refuseInheritedBuiltinCtorArgs(lowerer, info, expr);
      defineClassValueConstruct(lowerer, info);
      const args = lowerer.completeArgs(
        expr.arguments?.nodes ?? [],
        classValueParams(info),
        loc,
        expr,
      );
      const built = constructedFromValue(
        lowerer,
        info,
        narrowedCallee !== null
          ? checkedElementConstruction(lowerer, info, narrowedCallee, args, loc)
          : {
              kind: "newValue",
              callee,
              args,
              type: { kind: "object", className: info.def.name },
              loc,
            },
        expr,
      );
      // A runtime class slot widened from a union (`[Readable, Writable]`'s
      // elements hold EventEmitter values): the checker types the result as
      // the union of the arms' instances, which the checked class view
      // answers from the instance's class.
      if (info.def.runtime) {
        const resultT = lowerer.mapTypeOf(lowerer.typeOf(expr));
        if (resultT?.kind === "union") {
          const asserted = checkedClassUnionAssertion(lowerer, built, resultT, loc);
          if (asserted) return asserted;
        }
      }
      return built;
    }
    if (calleeT?.kind === "union") {
      const def = lowerer.unions.get(calleeT.unionId);
      if (def?.arms.some((a) => a.kind === "classval")) {
        if (
          def.arms.every(
            (arm) =>
              arm.kind === "classval" ||
              (isJsSourceFile(ts.getSourceFileOfNode(expr)) && isUnitType(arm)),
          ) &&
          lowerer.dynConvertible(calleeT)
        ) {
          const callee = lowerer.lowerExprExpecting(expr.expression, DYN);
          return lowerCheckedConstructor(lowerer, expr, callee);
        }
        lowerer.unsupported(
          "SC1090",
          expr,
          "constructing through a union of class values (annotate the slot with the common constructor type — e.g. `new () => Base` — or narrow first)",
        );
      }
    }
  }
  // Declared-but-unlowered stdlib classes (fallback surface: the
  // http/https Agent): the fence points at the lowered shapes instead
  // of the generic construction rejection.
  {
    const STDLIB_CTOR_HINTS: Record<string, string | undefined> = {
      Agent:
        "constructing an http Agent through an indirect class binding (spell the construction on the module binding — new http.Agent(...)/new https.Agent(...) or the named Agent import — which lowers to the Agent handle)",
    };
    const ctorName = ts.isIdentifier(expr.expression)
      ? expr.expression
      : ts.isPropertyAccessExpression(expr.expression) && ts.isIdentifier(expr.expression.name)
        ? expr.expression.name
        : null;
    if (ctorName !== null) {
      const raw = lowerer.checker.getSymbolAtLocation(ctorName);
      const sym =
        raw && raw.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(raw) : raw;
      const hint =
        sym && lowerer.isStdlibSymbol(sym) ? own(STDLIB_CTOR_HINTS, ts.symbolName(sym)) : undefined;
      if (hint !== undefined) {
        lowerer.unsupported("SC1090", expr, hint);
      }
    }
  }
  // `new` through a HELD primitive constructor (`new column.parse(raw)` where
  // the slot's type is `typeof String`): Node builds a wrapper object,
  // which the constructor's function value does not. Named here, where the
  // type says what the slot holds; `new String(x)` itself lowers above. The
  // refusal is the statement's, at run time: a program that never reaches
  // the statement builds and runs as it does under Node.
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    holdsPrimitiveConstructors(lowerer.typeOf(expr.expression), lowerer.typeCtx)
  ) {
    const diag = unsupportedDiag(
      "SC1090",
      locOf(expr),
      "'new' through a held String, Number, Boolean or BigInt constructor value (it builds a wrapper object)",
      "call the held constructor as a function for the primitive, or construct with the constructor's own name",
    );
    lowerer.runtimeFences.push(diag);
    // The build names the statement (SC6015): its refusal waits for it to run.
    lowerer.noteDeferredRefusal(expr, `${diag.code}: ${diag.message}`, diag.hint ?? "");
    const line =
      ts.getLineAndCharacterOfPosition(ts.getSourceFileOfNode(expr), diag.loc.start).line + 1;
    const never = lowerer.declareHiddenLocal("%never", DYN);
    never.mutable = true;
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: never.id, init: null, loc },
        {
          kind: "runtimeFence",
          code: diag.code,
          message: `${diag.message} [${diag.code} at ${diag.loc.file}:${line}]`,
          loc,
        },
      ],
      result: varRef(never.id, DYN, loc),
      diverges: true,
      type: DYN,
      loc,
    };
  }
  // Checked construction supports emitted classes and builtin typed arrays.
  const callee = tryLowerExpression(lowerer, expr.expression);
  // A callee whose VALUE is a primitive (`new (null)()`, `new (5)()`, and a
  // union whose arms are all primitives): JavaScript's IsConstructor step
  // throws Node's TypeError, which names the constructed expression. V8
  // evaluates the callee, then every argument, and only then checks, so the
  // arguments lower for their effects ahead of the throw.
  if (callee && isPrimitiveValueType(callee.type)) {
    return primitiveCalleeThrow(lowerer, expr, callee, loc);
  }
  // `new AsyncResource(...)` on a Node class native code has no value for:
  // the callee reads as a function that refuses when it is used
  // (builtin-function-fences.ts), which `new` cannot construct. Node
  // constructs the class, so the construction is refused by name here.
  {
    const refused = callee ? refusingFunctionNameOf(callee) : null;
    if (refused !== null) lowerer.noLowering(`new ${refused}`, expr);
  }
  if (callee && callee.type.kind === "union") {
    const arms = lowerer.unions.get(callee.type.unionId)?.arms ?? [];
    if (arms.length > 0 && arms.every(isPrimitiveValueType)) {
      return primitiveCalleeThrow(lowerer, expr, callee, loc);
    }
  }
  // A callee the CHECKER types as a primitive that still lowers to a
  // dynamic slot (`const n = null`, or a property whose initializer was
  // null): the same Node TypeError, but the value decides at run time,
  // because a JavaScript property keeps its initializer's type through a
  // later assignment (`reg.ctor = Foo; new reg.ctor()`). A typed
  // construction site and an `any` callee keep the lowering they had.
  if (callee && callee.type.kind === "dyn" && staticallyPrimitive(lowerer, expr.expression)) {
    return primitiveCheckedNew(lowerer, expr, callee, loc);
  }
  if (
    callee &&
    (callee.type.kind === "dyn" ||
      ((callee.type.kind === "func" || callee.type.kind === "classval") &&
        lowerer.dynConvertible(callee.type)))
  ) {
    let boxed = lowerer.coerceToExpected(callee, DYN);
    // A plain function's box carries its name: the construction's
    // prototype records it as `constructor`, which util.inspect prints
    // (`F { a: 2 }`).
    if (boxed.kind === "dynFrom" && boxed.fnName === undefined && callee.type.kind === "func") {
      const name = jsFuncNameOf(expr.expression, lowerer);
      if (name !== null) boxed = { ...boxed, fnName: name };
    }
    return lowerCheckedConstructor(lowerer, expr, boxed);
  }
  lowerer.unsupported(
    "SC1090",
    expr,
    "constructing values other than classes declared in the program",
  );
}

function lowerCheckedConstructor(lowerer: Lowerer, expr: ts.NewExpression, callee: IrExpr): IrExpr {
  const loc = locOf(expr);
  const args = expr.arguments?.nodes ?? [];
  if (args.some(ts.isSpreadElement)) {
    const packed = lowerer.completeArgs(args, [{ type: DYN, mode: "dynRest" }], loc, expr)[0]!;
    return checkedClassConstructionPacked(lowerer, callee, packed, loc);
  }
  return checkedClassConstruction(
    lowerer,
    callee,
    args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    loc,
  );
}

/** A checker-primitive callee whose value is a dynamic slot: the callee and
 * every argument evaluate, then the runtime primitive check throws Node's
 * "<callee> is not a constructor" — or, when the slot holds something else
 * after all, constructs it as a dynamic `new` always did. */
function primitiveCheckedNew(
  lowerer: Lowerer,
  expr: ts.NewExpression,
  callee: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const message = `${constructorSpelling(expr.expression)} is not a constructor`;
  const args = expr.arguments?.nodes ?? [];
  if (args.some(ts.isSpreadElement)) {
    const packed = lowerer.completeArgs(args, [{ type: DYN, mode: "dynRest" }], loc, expr)[0]!;
    return primitiveCheckedConstruction(lowerer, callee, message, [], loc, packed);
  }
  return primitiveCheckedConstruction(
    lowerer,
    callee,
    message,
    args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    loc,
  );
}

/** The always-throwing construction of a provably primitive callee. */
function primitiveCalleeThrow(
  lowerer: Lowerer,
  expr: ts.NewExpression,
  callee: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments?.nodes ?? [];
  const effects: IrExpr[] = [callee];
  if (args.some(ts.isSpreadElement)) {
    effects.push(lowerer.completeArgs(args, [{ type: DYN, mode: "dynRest" }], loc, expr)[0]!);
  } else {
    for (const arg of args) effects.push(lowerer.lowerExpr(arg));
  }
  return throwAfterEach(
    effects,
    throwTypeError(
      strLit(`${constructorSpelling(expr.expression)} is not a constructor`, loc),
      DYN,
      loc,
    ),
    loc,
  );
}

/** The constructed expression as V8 names it in "is not a constructor": its
 * source text, without the parentheses that only group it (`new (null)()`
 * reports "null is not a constructor") and with a call's argument list
 * abbreviated to "..." (`new (factory(null))()` reports "factory(...)",
 * `new (factory(o).f)()` "factory(...).f", `new o["f"]()` "o.f"). A comma
 * expression keeps V8's own "(a , b)" spelling. */
function constructorSpelling(node: ts.Expression): string {
  let spelled = node;
  while (ts.isParenthesizedExpression(spelled)) spelled = spelled.expression;
  if (ts.isCallExpression(spelled)) return `${constructorSpelling(spelled.expression)}(...)`;
  if (ts.isPropertyAccessExpression(spelled)) {
    return `${constructorSpelling(spelled.expression)}.${spelled.name.text}`;
  }
  if (
    ts.isElementAccessExpression(spelled) &&
    ts.isStringLiteralLike(spelled.argumentExpression) &&
    /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(spelled.argumentExpression.text)
  ) {
    return `${constructorSpelling(spelled.expression)}.${spelled.argumentExpression.text}`;
  }
  if (ts.isBinaryExpression(spelled) && spelled.operatorToken.kind === ts.SyntaxKind.CommaToken) {
    return `(${constructorSpelling(spelled.left)} , ${constructorSpelling(spelled.right)})`;
  }
  return spelled.getText();
}

/** A getter/setter invocation over an accessor target's receiver — the
 * same whole-program devirtualization as method calls: a virtualCall
 * when some strict subclass of the receiver's static class overrides
 * this HALF of the accessor (get and set devirtualize independently),
 * a direct call of the nearest declaration otherwise. */
export function accessorCall(
  lowerer: Lowerer,
  className: string,
  member: string,
  obj: IrExpr,
  extraArgs: IrExpr[],
  ret: IrType,
  loc: SrcLoc,
): IrExpr {
  const info = lowerer.classes.get(className);
  if (!info)
    throw new InternalCompilerError(`lowerer bug: accessor call on unknown class ${className}`);
  const found = lowerer.findMethodOn(info, member);
  if (!found) throw new InternalCompilerError(`lowerer bug: no ${member} on ${className}`);
  // The abstract direct-call fence, accessor form (see
  // lowerObjectMethodCall): an abstract accessor with no concrete
  // override below has no implementation for a direct call to target.
  if (found.sig.abstract === true && !lowerer.overrideBelow(info, member)) {
    lowerer.pushDiag(
      unsupportedDiag(
        "SC1090",
        loc,
        `${member.startsWith("get:") ? "reads" : "writes"} of the abstract accessor '${member.slice(4)}' with no concrete implementation below the receiver's static class`,
      ),
    );
    throw new PoisonError();
  }
  if (lowerer.overrideBelow(info, member)) lowerer.noteVirtualEdge(info, member);
  else lowerer.noteEdge(`%${found.declarer.def.name}.${member}`);
  if (lowerer.overrideBelow(info, member)) {
    return {
      kind: "virtualCall",
      className: info.def.name,
      method: member,
      args: [lowerer.upcastTo(obj, info.def.name), ...extraArgs],
      type: ret,
      loc,
    };
  }
  return {
    kind: "call",
    callee: `%${found.declarer.def.name}.${member}`,
    args: [lowerer.upcastTo(obj, found.declarer.def.name), ...extraArgs],
    type: ret,
    loc,
  };
}

/** The generic function-like INITIALIZER behind a class FIELD —
 * `time = async <T>(...) => {...}` or `= function g<T>(...) {...}`
 * (parens stripped): bindingGenericFnNodeOf's shape rule, member form.
 * Null when the field isn't that shape. */
function genericFieldFnNodeOf(
  member: ts.PropertyDeclaration,
): ts.FunctionExpression | ts.ArrowFunction | null {
  if (member.initializer === undefined) return null;
  let init: ts.Expression = member.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (
    (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
    init.typeParameters !== undefined &&
    init.body !== undefined
  ) {
    return init;
  }
  return null;
}

/** The lifted `new crypto.X509Certificate(d)` constructor: raw decodes the
 * input once (Node's PEM error throws here), and every other field reads
 * raw. subjectAltName, infoAccess and signatureAlgorithm hold undefined
 * where the runtime answers "". */
/** The X509Certificate record `t` built from `data`, a certificate Buffer
 * (PEM or DER) or PEM string, through the interned constructor helper.
 * `der` marks a Buffer known to hold a certificate's DER (a TLS socket's),
 * which is read without looking for PEM armor inside it. */
export function x509RecordCall(
  lowerer: Lowerer,
  data: IrExpr,
  t: IrType & { kind: "record" },
  loc: SrcLoc,
  der = false,
): IrExpr {
  const isBytes = data.type.kind === "bytes" && data.type.elem === "u8";
  const key = `x509.record:${der ? "der" : isBytes ? "bytes" : "str"}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%x509.record", key);
    lowerer.valueHelpers.set(key, helper);
    lowerer.liftedFns.push(x509RecordHelper(lowerer, helper, data.type, t, isBytes, der, loc));
  }
  return { kind: "call", callee: helper, args: [data], type: t, loc };
}

function x509RecordHelper(
  lowerer: Lowerer,
  name: string,
  dataT: IrType,
  t: IrType & { kind: "record" },
  isBytes: boolean,
  der: boolean,
  loc: SrcLoc,
): IrFunction {
  const shape = lowerer.shapes.get(t.shapeId);
  if (!shape) throw new InternalCompilerError("lowerer bug: X509Certificate shape unregistered");
  const raw: IrExpr = { kind: "varRef", localId: "raw.0", type: BYTES_U8, loc };
  const call = (fn: IrLibFn, type: IrType): IrExpr => ({
    kind: "libCall",
    fn,
    args: [raw],
    type,
    loc,
  });
  const locals: IrLocal[] = [
    { id: "d.0", name: "d", type: dataT, mutable: false },
    { id: "raw.0", name: "raw", type: BYTES_U8, mutable: false },
  ];
  const decls: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "raw.0",
      init: {
        kind: "libCall",
        fn: der ? "crypto.x509RawDer" : isBytes ? "crypto.x509Raw" : "crypto.x509RawStr",
        args: [{ kind: "varRef", localId: "d.0", type: dataT, loc }],
        type: BYTES_U8,
        loc,
      },
      loc,
    },
  ];
  const validTime = (fn: IrLibFn): IrExpr => ({
    kind: "libCall",
    fn: "date.newString",
    args: [call(fn, STRING)],
    type: DATE_T,
    loc,
  });
  const values: Record<string, (type: IrType) => IrExpr> = {
    ca: () => call("crypto.x509Ca", BOOL),
    fingerprint: () => call("crypto.x509Fingerprint", STRING),
    fingerprint256: () => call("crypto.x509Fingerprint256", STRING),
    fingerprint512: () => call("crypto.x509Fingerprint512", STRING),
    subject: () => call("crypto.x509Subject", STRING),
    subjectAltName: (type) => optionalText("san", "crypto.x509SubjectAltName", type),
    infoAccess: (type) => optionalText("access", "crypto.x509InfoAccess", type),
    keyUsage: (type) => optionalArray("keyusage", "crypto.x509KeyUsage", type),
    issuer: () => call("crypto.x509Issuer", STRING),
    raw: () => raw,
    serialNumber: () => call("crypto.x509SerialNumber", STRING),
    signatureAlgorithm: (type) => optionalText("sigalg", "crypto.x509SignatureAlgorithm", type),
    signatureAlgorithmOid: () => call("crypto.x509SignatureAlgorithmOid", STRING),
    validFrom: () => call("crypto.x509ValidFrom", STRING),
    validFromDate: () => validTime("crypto.x509ValidFrom"),
    validTo: () => call("crypto.x509ValidTo", STRING),
    validToDate: () => validTime("crypto.x509ValidTo"),
    [X509_PUBLIC_KEY_FIELD]: () => ({
      kind: "dynFrom",
      value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
      type: DYN,
      loc,
    }),
    // A copy: writes into `raw` must not reach the methods.
    [X509_DER_FIELD]: () => call("crypto.x509RawDer", BYTES_U8),
  };
  /** A string | undefined field: the runtime's text, or undefined for "". */
  function optionalText(local: string, fn: IrLibFn, type: IrType): IrExpr {
    if (type.kind !== "union")
      throw new InternalCompilerError("lowerer bug: X509Certificate optional field type");
    const def = lowerer.unions.get(type.unionId);
    const stringTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
    const undefinedTag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
    if (stringTag < 0 || undefinedTag < 0)
      throw new InternalCompilerError("lowerer bug: X509Certificate optional field arms");
    const id = `${local}.0`;
    locals.push({ id, name: local, type: STRING, mutable: false });
    decls.push({ kind: "varDecl", localId: id, init: call(fn, STRING), loc });
    const text: IrExpr = { kind: "varRef", localId: id, type: STRING, loc };
    return {
      kind: "ternary",
      cond: {
        kind: "strEq",
        negated: false,
        left: text,
        right: { kind: "strLit", value: "", type: STRING, loc },
        type: BOOL,
        loc,
      },
      then: {
        kind: "unionWrap",
        unionId: type.unionId,
        tag: undefinedTag,
        value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type,
        loc,
      },
      else_: { kind: "unionWrap", unionId: type.unionId, tag: stringTag, value: text, type, loc },
      type,
      loc,
    };
  }
  /** A string[] | undefined field: the runtime's dynamic array, or undefined
   * when the extension is absent. */
  function optionalArray(local: string, fn: IrLibFn, type: IrType): IrExpr {
    if (type.kind !== "union")
      throw new InternalCompilerError("lowerer bug: X509Certificate optional array field type");
    const def = lowerer.unions.get(type.unionId);
    const arrayTag = def ? def.arms.findIndex((a) => a.kind === "array") : -1;
    const undefinedTag = def ? def.arms.findIndex((a) => a.kind === "undefinedT") : -1;
    if (arrayTag < 0 || undefinedTag < 0)
      throw new InternalCompilerError("lowerer bug: X509Certificate optional array field arms");
    const arrayType = def!.arms[arrayTag] as IrType & { kind: "array" };
    const id = `${local}.0`;
    locals.push({ id, name: local, type: DYN, mutable: false });
    decls.push({ kind: "varDecl", localId: id, init: call(fn, DYN), loc });
    const value: IrExpr = { kind: "varRef", localId: id, type: DYN, loc };
    return {
      kind: "ternary",
      cond: { kind: "dynTest", test: "array", value, type: BOOL, loc },
      then: {
        kind: "unionWrap",
        unionId: type.unionId,
        tag: arrayTag,
        value: { kind: "dynCheck", value, type: arrayType, loc },
        type,
        loc,
      },
      else_: {
        kind: "unionWrap",
        unionId: type.unionId,
        tag: undefinedTag,
        value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type,
        loc,
      },
      type,
      loc,
    };
  }
  const fields = shape.fields.map((f) => {
    const value = values[f.name];
    if (!value) throw new InternalCompilerError(`lowerer bug: X509Certificate field ${f.name}`);
    return { name: f.name, value: value(f.type) };
  });
  return {
    name,
    params: [{ localId: "d.0", name: "d", type: dataT }],
    returnType: t,
    locals,
    body: [...decls, { kind: "return", value: { kind: "recordLit", fields, type: t, loc }, loc }],
    loc,
  };
}

/** Whether a JavaScript class's own binding is the target of
 * `Object.defineProperty`/`defineProperties` or `Reflect.deleteProperty` in
 * its file (`Object.defineProperty(Definition, "name", { value })`,
 * `Reflect.deleteProperty(Response, "getResponseState")`): its constructor
 * then needs a live own-property table. */
function definedThroughReflection(lowerer: Lowerer, decl: ts.ClassLikeDeclaration): boolean {
  const name = decl.name;
  if (name === undefined) return false;
  const targets = reflectedClassTargets(lowerer);
  if (targets.unjudged) return true;
  if (targets.types.size === 0) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(name);
  if (symbol === undefined) return false;
  // A mutation makes the class's table live whatever name it uses, and from
  // whatever file it runs: the class identifier, an import of it, an alias
  // (`const Alias = C`), or a binding the checker types as the same
  // constructor (`typeof C`).
  return targets.types.has(lowerer.checker.getTypeAtLocation(name)) || targets.symbols.has(symbol);
}

/** Every class value the program hands to `Object.assign`,
 *  `Object.defineProperty`, `Object.defineProperties` or
 *  `Reflect.deleteProperty`, by the checker's type for it and by every symbol
 *  an alias chain runs through.
 *
 * The question is about a class value, not about a file: a wrapper installed
 * in another module (`Object.assign(imported, { ... })`) mutates the same
 * class object, and a direct call that skipped the table would keep reading
 * the collected method. One pass over the program's own sources answers it,
 * memoized on the lowering pass. */
export function reflectedClassTargets(lowerer: Lowerer): {
  types: Set<ts.Type>;
  symbols: Set<ts.Symbol>;
  /** A target the checker types as `any` or `unknown`: the program reflects
   * on a value the compiler cannot name, so every class keeps a live table. */
  unjudged: boolean;
} {
  const cached = lowerer.reflectedClassTargets;
  if (cached !== null) return cached;
  const types = new Set<ts.Type>();
  const symbols = new Set<ts.Symbol>();
  let unjudged = false;
  /** The next link of a symbol's const-alias chain, worked out once per symbol.
   * The checker resolves an alias and finds the const's declaration, and two
   * targets whose chains share a tail — the usual shape, one class reached
   * through a chain of aliases — asked for those links again for every target,
   * which made a program of N aliased targets cost N² checker calls. */
  const aliasNext = new Map<ts.Symbol, ts.Symbol | null>();
  const aliasStep = (sym: ts.Symbol): ts.Symbol | null => {
    const cached = aliasNext.get(sym);
    if (cached !== undefined) return cached;
    reflectedAliasSteps++;
    let next = sym;
    if ((next.flags & ts.SymbolFlags.Alias) !== 0) next = lowerer.checker.getAliasedSymbol(next);
    /* The symbol an alias names is part of the chain: the class value is the
     * import, its target and every const between. */
    if (next !== sym) {
      aliasNext.set(sym, next);
      return next;
    }
    const alias = next.declarations?.find(
      (d): d is ts.VariableDeclaration =>
        ts.isVariableDeclaration(d) && d.initializer !== undefined,
    );
    if (alias === undefined || alias.initializer === undefined) {
      aliasNext.set(sym, null);
      return null;
    }
    let init = alias.initializer;
    while (
      ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isNonNullExpression(init) ||
      ts.isSatisfiesExpression(init) ||
      ts.isTypeAssertion(init)
    )
      init = init.expression;
    const resolved = ts.isIdentifier(init)
      ? (lowerer.checker.getSymbolAtLocation(init) ?? null)
      : null;
    aliasNext.set(sym, resolved);
    return resolved;
  };
  /** The symbols this census has added with their chain, because every alias a
   * target's chain runs through is a target of its own in the usual shape:
   * one `Object.assign` per link. Walking each target's chain from its start
   * re-visits the tail below it once per target — N²/2 links for a chain of N
   * — so the walk stops at the first symbol it has already added whole. */
  const chainAdded = new Set<ts.Symbol>();
  /** Adds every symbol a target's const-alias chain runs through, each alias
   * once however many targets share it. */
  const addAliasChain = (start: ts.Symbol): void => {
    for (let sym: ts.Symbol | null = start; sym !== null; sym = aliasStep(sym)) {
      if (chainAdded.has(sym)) return;
      reflectedAliasLinks++;
      chainAdded.add(sym);
      symbols.add(sym);
    }
  };
  const record = (target: ts.Expression | undefined): void => {
    if (target === undefined) return;
    let t = target;
    while (
      ts.isParenthesizedExpression(t) ||
      ts.isAsExpression(t) ||
      ts.isNonNullExpression(t) ||
      ts.isSatisfiesExpression(t) ||
      ts.isTypeAssertion(t)
    )
      t = t.expression;
    /* The wrapper receives one of the values the expression can answer. A comma
     * answer is its right operand, a conditional answer is either branch, and a
     * logical one is either side: the class value the wrapper mutates is among
     * them, so every one joins the census. Reading only the expression's own
     * type missed all of these — `Object.assign(flag ? A : B, { check })` left
     * both classes unmarked, and their static calls stayed direct to the
     * collected method past the wrapper. */
    if (ts.isBinaryExpression(t) && t.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      record(t.right);
      return;
    }
    if (ts.isConditionalExpression(t)) {
      record(t.whenTrue);
      record(t.whenFalse);
      return;
    }
    if (
      ts.isBinaryExpression(t) &&
      (t.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        t.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        t.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      record(t.left);
      record(t.right);
      return;
    }
    /* A call that answers a constructor is the same class value as the class
     * itself: `Object.assign(makeService(), { check })` wraps the class the
     * call returns, and an ordinary static call on any expression of that type
     * has to read the table. The call's type is the constructor it answers. */
    if (ts.isCallExpression(t)) {
      const type = lowerer.checker.getTypeAtLocation(t);
      types.add(type);
      if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) unjudged = true;
      // The type a call answers is not always the object a class's own
      // binding answers, so match by the class symbol too: a constructor type
      // carries its class's symbol, and the call site is the same class value.
      if (
        (type.flags & ts.TypeFlags.Object) !== 0 &&
        lowerer.checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length > 0
      ) {
        const symbol = type.getSymbol();
        if (symbol !== undefined) symbols.add(symbol);
        /* A structural constructor — a function declared to answer
         * `new () => Service` — carries the signature's symbol, not the
         * class's, so the class value it yields was missed and its statics kept
         * reading the collected fields: the wrapper the program installed
         * through Object.assign was bypassed. The class is named by what the
         * construct signature answers, which is what the type mapping reads: a
         * `prototype` member's annotation may name anything at all (an
         * unrelated empty class, `object`), and a census that read the
         * annotation would mark that class and leave the real one unmarked. A
         * constructor whose signatures name no class leaves the census unable
         * to say what the program mutates, and then every class keeps its live
         * table. */
        let named = false;
        for (const signature of lowerer.checker.getConstructSignatures(type)) {
          const instance = lowerer.checker.getReturnTypeOfSignature(signature).getSymbol();
          if (instance === undefined) continue;
          /* Only a symbol that IS a class joins the census. A named interface
           * used as a record is not one: a factory typed as a structural
           * constructor over it can answer a real JS class, and counting the
           * interface as a known class let the ordinary static call read
           * collected fields and skip the table a program wrapped through
           * Object.assign. Any other answer leaves the class with its live
           * table, which is the base's behaviour. */
          if ((instance.flags & ts.SymbolFlags.Class) !== 0) symbols.add(instance);
          else unjudged = true;
          named = true;
        }
        if (!named) unjudged = true;
      }
      return;
    }
    /* A class value reached through a namespace or a static chain
     * (`ns.Cls`, `ns.Sub.Cls`) is the same class object: the checker answers
     * the class's own symbol for the property access, so it joins the set the
     * same way an identifier does. */
    if (
      !ts.isIdentifier(t) &&
      !ts.isPropertyAccessExpression(t) &&
      !ts.isElementAccessExpression(t)
    )
      return;
    types.add(lowerer.checker.getTypeAtLocation(t));
    const sym = lowerer.checker.getSymbolAtLocation(t);
    if (sym !== undefined) addAliasChain(sym);
  };
  /* Which file can hold a reflection call is decided from the call's syntax, not
   * from the file's text. A test for the spelling `Object.assign` skipped every
   * file that spaced the dot out, put a comment before the member name, or
   * spelled the member in brackets, and a class wrapped there stayed unmarked:
   * its static calls read the collected method past the wrapper. The walk visits
   * each implementation file once, like the other whole-program censuses. */
  const reflectionCallMember = (callee: ts.Expression): string | null => {
    let expr: ts.Expression = callee;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    let access: ts.PropertyAccessExpression | ts.ElementAccessExpression;
    let name: string;
    let base: ts.Expression;
    if (ts.isPropertyAccessExpression(expr)) {
      access = expr;
      name = expr.name.text;
      base = expr.expression;
    } else if (
      ts.isElementAccessExpression(expr) &&
      ts.isStringLiteralLike(expr.argumentExpression)
    ) {
      access = expr;
      name = expr.argumentExpression.text;
      base = expr.expression;
    } else return null;
    if (lowerer.chainBlocked(access)) return null;
    if (name === "deleteProperty") return lowerer.isStdlibGlobal(base, "Reflect") ? name : null;
    if (name === "assign" || name === "defineProperty" || name === "defineProperties")
      return lowerer.isStdlibGlobal(base, "Object") ? name : null;
    return null;
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    ts.walkPreorder(sf, (node) => {
      if (!ts.isCallExpression(node)) return undefined;
      if (reflectionCallMember(node.expression) === null) return undefined;
      record(node.arguments.nodes[0]);
      return undefined;
    });
  }
  const targets = { types, symbols, unjudged };
  lowerer.reflectedClassTargets = targets;
  return targets;
}

/** The failure group of a class the program declares but did not collect
 * (its own declaration was rejected), or null for any other symbol. */
function rejectedProgramClassGroup(lowerer: Lowerer, symbol: ts.Symbol | null): string | null {
  if (symbol === null) return null;
  const recorded = lowerer.rejectedGroups.get(symbol);
  if (recorded !== undefined) return recorded;
  const decl = symbol.declarations.find((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d));
  if (decl === undefined || ts.getSourceFileOfNode(decl).isDeclarationFile) return null;
  return declarationGroupKey(symbol);
}

/** The const-alias links the reflection census resolved with the checker since
 * the last read. A chain shared by many targets is resolved once, so a program
 * with N aliased targets costs N links, not N². A scaling test reads this. */
let reflectedAliasSteps = 0;

/** The alias links the census walked since the last read. Walking each target's
 * chain from its start re-visits the tail below it — N²/2 links for a chain of
 * N targets — so each alias is walked once however many targets share it. A
 * scaling test reads this. */
let reflectedAliasLinks = 0;

/** The alias links the census resolved with the checker since the last read. */
export function takeReflectedAliasSteps(): number {
  const count = reflectedAliasSteps;
  reflectedAliasSteps = 0;
  return count;
}

/** The alias links the census walked since the last read. */
export function takeReflectedAliasLinks(): number {
  const count = reflectedAliasLinks;
  reflectedAliasLinks = 0;
  return count;
}
