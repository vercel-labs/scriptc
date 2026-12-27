import { shapeOverlayAnnotated } from "../shape-inference/index.js";
import { layoutReturnType } from "./structural-instances.js";
import {
  typedArgumentsCandidate,
  typedArgumentsShapes,
  typedArgumentsTarget,
} from "./typed-arguments.js";
import { InternalCompilerError } from "../../errors.js";
import * as ts from "../ts7/adapter.js";
import { argumentsAliasingUnobservable, bodyReadsArguments } from "../arguments-usage.js";
import type { Lowerer } from "./lowerer.js";
import { isRevocablePairType, proxyTaintedAssignmentSymbols } from "./expressions/proxy-sources.js";
import {
  canBoxFuncIntoDyn,
  DYN,
  type IrExpr,
  type IrFunction,
  type IrType,
  UNDEFINED_T,
  VOID,
  isUnitType,
  typeEquals,
} from "../../ir/ir.js";
import { isJsSourceFile, isNodeEsmFile, locOf } from "../program.js";
import {
  genResultRecord,
  restTupleParamTypes,
  isAnyArrayType,
  isUnitOnlyTsType,
  jsOpenObjectType,
  unitOnlyUnion,
} from "../type-mapper.js";
import { dynFallbackType } from "./lowerer.js";
import { builtinModuleFnOf } from "./surfaces.js";
import { mixinFnShapeOf } from "./lower-mixins.js";
import { isStreamUndefCallExpr } from "./lower-server.js";
import { nsPathPrefix } from "./lower-namespaces.js";
import { declSymbolOf } from "./lower-modules.js";
import { npmStaticPackageOfPath } from "../npm-static.js";
import { funcSlotAdaptable, restPackingAdapterFits } from "./coercions/function-adapters.js";
import { implicitMonoFile, implicitAnyParamSymbolsOf } from "./generic-functions.js";
import { mayResolveThroughThen } from "./promise-resolution.js";

/** How a parameter participates in CALL-SITE COMPLETION (the frontend
 * completes every call to the one full signature, so the IR and backends
 * stay count-exact — see docs/ir.md). `required` params must be passed;
 * `omittable` params (declared `x?: T` or `x: T = e`) may be omitted by a
 * trailing-suffix call, and the frontend appends the interned undefined arm;
 * `rest` (always last) receives the surplus arguments packed into one array
 * literal at each call site. `arguments` is a hidden slot containing every
 * actual argument, including those bound to named parameters. */
export type ParamMode = "required" | "omittable" | "rest" | "dynRest" | "arguments";

/** One parameter of a signature, as call sites and callee prologues see it.
 * `type` is the ABI type — what the emitted LLVM parameter carries: the
 * checker's `T | undefined` union for `x?: T`, a synthesized `T | undefined`
 * union for `x: T = e`, `T[]` for `...xs: T[]`, the plain declared type
 * otherwise. `bodyType` is present exactly for DEFAULTED program params:
 * the plain T the body sees after the prologue applies the default (see
 * declareParams). `callDefault` is the compile-time default value for a
 * table-backed builtin's omittable slot. `entryNarrow` marks a dyn ABI slot
 * inherited from a JavaScript base method whose TypeScript override declares
 * a typed parameter: the prologue narrows the checked value to that type.
 * `slotType` is the ABI type of a function literal's parameter that the slot
 * the literal is written into passes at another type (slotSignatureAdoption):
 * the body binds `type`, converted from it at entry. */
export interface ParamShape {
  type: IrType;
  mode: ParamMode;
  bodyType?: IrType;
  callDefault?: IrExpr;
  entryNarrow?: IrType;
  slotType?: IrType;
  /** One flattened position of a fixed-tuple rest parameter
   * (restTupleShapes): the declaration's last parameter owns every shape
   * from its index on, and the body binds the tuple (declareParams). */
  restTuple?: true;
}

export interface FnSig {
  name: string;
  params: ParamShape[];
  /** Call-site result type — Promise<inner> for async functions, the
   * generator type for generator functions. */
  returnType: IrType;
  /** Async: the IrFunction's returnType is the promise's INNER type, or
   * the generator's TReturn when generator is also present. */
  isAsync?: boolean;
  /** Generator: the IrFunction's returnType is the TReturn channel; the
   * yield/next channels ride here (IrFunction.generator's exact shape). */
  generator?: { yieldT: IrType; nextT: IrType; resultType: IrType & { kind: "record" } };
}

export function funcTypeFromParamShapes(
  shapes: readonly ParamShape[],
  ret: IrType,
): IrType & { kind: "func" } {
  const typedRest = shapes.some((shape) => shape.mode === "rest");
  const dynRest = shapes.some((shape) => shape.mode === "dynRest");
  const argumentsAll = shapes.some((shape) => shape.mode === "arguments");
  return {
    kind: "func",
    params: shapes
      .filter((shape) => shape.mode !== "dynRest" && shape.mode !== "arguments")
      .map((shape) => shape.type),
    ret,
    ...(typedRest || dynRest || argumentsAll ? { rest: true as const } : {}),
    ...(argumentsAll ? { argumentsAll: true as const } : {}),
    ...(typedRest ? { restAbi: "typed" as const } : {}),
  };
}

/** Registers `const alias = overloadedDeclaration` as a compile-time
 * callable projection. The source function's one implementation ABI is
 * already collected in fnSigsBySymbol; each direct call still uses the
 * TS7-resolved overload result bridge. The alias owns no storage, and a
 * value read materializes the source function's interned closure, so JS
 * identity (`alias === source`) is preserved. */
export function registerOverloadedCallableAlias(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): boolean {
  if (!ts.isIdentifier(decl.name) || !decl.initializer) return false;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isIdentifier(init)) return false;
  const aliasType = lowerer.typeOf(decl.name);
  if (lowerer.checker.getCallSignatures(aliasType).length < 2) return false;
  const sourceSymbol = lowerer.resolveValueSymbol(init);
  if (!sourceSymbol) return false;
  const sourceProjection = lowerer.staticCallables.get(sourceSymbol);
  const signature =
    lowerer.fnSigsBySymbol.get(sourceSymbol) ??
    (sourceProjection?.kind === "declared-function" ? sourceProjection.signature : undefined);
  if (!signature) return false;
  const aliasSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (!aliasSymbol) return false;
  lowerer.staticCallables.set(aliasSymbol, { kind: "declared-function", signature });
  return true;
}

/** The binary operators whose result is fixed by their operand values, so a
 * constant expression can neither throw nor observe anything. */
const CONSTANT_BINARY_TOKENS: ReadonlySet<number> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
]);

/** The initializer of the module-level `const` that `name` reads, if this
 * source file declares one. The parameter scope of a default initializer sees
 * module bindings, never the body's own declarations, so the outermost
 * `const` of that name is the one the expression reads. */
function moduleConstInitializer(name: ts.Identifier): ts.Expression | undefined {
  let scope: ts.Node | undefined = name.parent;
  while (scope !== undefined && !ts.isSourceFile(scope)) scope = scope.parent;
  if (scope === undefined) return undefined;
  for (const stmt of scope.statements.nodes) {
    if (!ts.isVariableStatement(stmt)) continue;
    const list = stmt.declarationList;
    if ((list.flags & ts.NodeFlags.Const) === 0) continue;
    for (const decl of list.declarations.nodes) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name.text) return decl.initializer;
    }
  }
  return undefined;
}

/** An expression whose evaluation can neither throw nor observe anything: the
 * defaults that leave a parameter binding unobservable at the call. Literals,
 * arithmetic over them, and module-level `const` names bound to such an
 * expression all qualify. `names` and `depth` terminate a `const a = b`
 * cycle. */
function constantExpression(expression: ts.Expression, names: Set<string>, depth: number): boolean {
  if (depth > 8) return false;
  let expr: ts.Expression = expression;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (
    ts.isNumericLiteral(expr) ||
    ts.isStringLiteralLike(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isTrueLiteral(expr) ||
    ts.isFalseLiteral(expr) ||
    ts.isNullLiteral(expr)
  )
    return true;
  if (ts.isPrefixUnaryExpression(expr)) {
    const operator = expr.operator;
    if (
      operator !== ts.SyntaxKind.MinusToken &&
      operator !== ts.SyntaxKind.PlusToken &&
      operator !== ts.SyntaxKind.TildeToken
    )
      return false;
    return constantExpression(expr.operand, names, depth + 1);
  }
  if (ts.isBinaryExpression(expr)) {
    return (
      CONSTANT_BINARY_TOKENS.has(expr.operatorToken.kind) &&
      constantExpression(expr.left, names, depth + 1) &&
      constantExpression(expr.right, names, depth + 1)
    );
  }
  if (ts.isIdentifier(expr)) {
    if (expr.text === "undefined" || expr.text === "NaN" || expr.text === "Infinity") return true;
    if (names.has(expr.text)) return false;
    const initializer = moduleConstInitializer(expr);
    if (initializer === undefined) return false;
    names.add(expr.text);
    const constant = constantExpression(initializer, names, depth + 1);
    names.delete(expr.text);
    return constant;
  }
  return false;
}

/** Whether a generator's parameter prologue is observable at the CALL.
 *
 * FunctionDeclarationInstantiation runs before GeneratorStart, so a
 * parameter that destructures (RequireObjectCoercible and the property
 * reads), a default that evaluates anything, a rest pattern, or a body that
 * reads `arguments` must run when the generator is called. A plain
 * identifier parameter — even one with a constant default, which only selects
 * a value — binds nothing observable, and keeps the lowering that binds it on
 * the first resume. */
export function generatorParamsBindAtCall(node: ts.SignatureDeclaration): boolean {
  for (const param of node.parameters.nodes) {
    if (!ts.isIdentifier(param.name)) return true;
    if (param.initializer !== undefined && !constantExpression(param.initializer, new Set(), 0))
      return true;
  }
  return bodyReadsArguments(node);
}

export function generatorMeta(
  lowerer: Lowerer,
  type: IrType & { kind: "generator" },
): NonNullable<IrFunction["generator"]> {
  const resultType = genResultRecord(type.yieldT, type.retT, lowerer.shapes, lowerer.unions);
  if (resultType === null) {
    throw new InternalCompilerError(
      "lowerer bug: mapped generator without an IteratorResult record",
    );
  }
  return { yieldT: type.yieldT, nextT: type.nextT, resultType };
}

/** A function expression stored as a prototype method: `C.prototype.name =
 * function (...) {}` or `C.prototype[key] = function (...) {}`
 * (parentheses allowed around the function). */
export function prototypeAssignedFunction(fn: ts.Node | undefined): boolean {
  if (fn === undefined || !ts.isFunctionExpression(fn)) return false;
  let node: ts.Node = fn;
  while (node.parent !== undefined && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (
    parent === undefined ||
    !ts.isBinaryExpression(parent) ||
    parent.right !== node ||
    parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !(ts.isPropertyAccessExpression(parent.left) || ts.isElementAccessExpression(parent.left))
  )
    return false;
  const owner = parent.left.expression;
  return ts.isPropertyAccessExpression(owner) && owner.name.text === "prototype";
}

/** A parameter with a type annotation or a JSDoc `@param`/`@type` tag. */
export function documentedParameter(param: ts.ParameterDeclaration): boolean {
  if (param.type !== undefined) return true;
  // The doc block can sit above the declaration that holds the function
  // (`/** @param ... */ export const open = config => ...`), not only
  // above the arrow itself: start the span at the enclosing statement.
  let owner: ts.Node | undefined = param.parent;
  while (owner !== undefined && (ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)))
    owner = owner.parent;
  if (owner !== undefined && ts.isVariableDeclaration(owner)) owner = owner.parent?.parent ?? owner;
  // The doc block may be the leading trivia of the function/method or of
  // the statement that initializes it; `pos` can start after that trivia.
  for (const candidate of [param.parent, owner]) {
    if (candidate === undefined) continue;
    const doc = ownJsDocBlock(candidate);
    if (doc !== null) return /@(?:param|type)\b/.test(doc);
  }
  return /@(?:param|type)\b/.test(
    ts
      .getSourceFileOfNode(param)
      .text.slice(owner?.pos ?? param.parent?.pos ?? param.pos, ts.tokenStartOfNode(param)),
  );
}

/** The node whose JSDoc documents `param`: the function or method that
 * declares it, or the statement that initializes an arrow or function
 * expression. */
function parameterJsDocOwner(param: ts.ParameterDeclaration): ts.Node | undefined {
  let owner: ts.Node | undefined = param.parent;
  while (owner !== undefined && (ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)))
    owner = owner.parent;
  if (owner !== undefined && ts.isVariableDeclaration(owner)) owner = owner.parent?.parent ?? owner;
  return owner;
}

/** The `@param` tags the checker reads for `param`: the tags of the LAST
 * JSDoc comment attached to the declaration (an earlier comment documents an
 * overload), whether that comment sits on the function or method itself or
 * above the statement that initializes an arrow or function expression. The
 * parsed tags carry `@arg` and `@argument` aliases, Unicode names and types
 * with braces in string literals exactly as the parser saw them. */
function parameterJsDocTags(param: ts.ParameterDeclaration): readonly ts.JSDocParameterTag[] {
  for (const candidate of [param.parent, parameterJsDocOwner(param)]) {
    if (candidate === undefined) continue;
    const docs = candidate.jsDoc;
    const doc = docs?.[docs.length - 1];
    if (doc === undefined) continue;
    const tags: ts.JSDocParameterTag[] = [];
    for (const tag of doc.tags?.nodes ?? []) {
      if (ts.isJSDocParameterTag(tag)) tags.push(tag);
    }
    return tags;
  }
  return [];
}

/** A destructured JavaScript parameter that a qualified JSDoc tag documents
 * (`@param {string} options.value`, with no tag for the parameter itself).
 * The checker attributes a pattern parameter's tag by POSITION (an
 * identifier parameter's by name), so the tag at this parameter's index says
 * whether one of its properties, not the parameter, is documented. Node
 * hands the callee the object the caller passed: an unchecked file keeps
 * that object in the slot and reads the pattern's properties from it,
 * whatever type the property tag names. Checked files keep their existing
 * rejection of the same tags. */
function jsPropertyTaggedPatternParameter(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
): boolean {
  if (!ts.isObjectBindingPattern(param.name)) return false;
  const source = ts.getSourceFileOfNode(param);
  if (!isJsSourceFile(source) || lowerer.checkedJsFile(source)) return false;
  const fn = param.parent;
  const parameters = fn?.parameters;
  if (parameters === undefined) return false;
  const index = parameters.nodes.indexOf(param);
  if (index < 0) return false;
  const tag = parameterJsDocTags(param)[index];
  return tag !== undefined && ts.isQualifiedName(tag.name);
}

/** A documented parameter in a JavaScript file TypeScript checks. */
export function checkedJsDocumentedParameter(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
): boolean {
  if (
    param.parent !== undefined &&
    shapeOverlayAnnotated(param.parent) &&
    documentedParameter(param)
  )
    return true;
  return lowerer.checkedJsFile(ts.getSourceFileOfNode(param)) && documentedParameter(param);
}

/** Whether a JavaScript parameter's annotated type names a class (or a union
 * with one): the nominal arm a caller's value would have to be an instance
 * of, which a plain object is not. */
function jsParameterSlotIsClass(lowerer: Lowerer, param: ts.ParameterDeclaration): boolean {
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(param.name));
  if (mapped === null) return false;
  const arms =
    mapped.kind === "union" ? (lowerer.unions.get(mapped.unionId)?.arms ?? []) : [mapped];
  return arms.some((arm) => arm.kind === "object");
}

/** The JSDoc block immediately above `node`, when only whitespace sits
 * between it and the node's first token: the declaration's OWN documentation.
 * A member's `parent.pos` reaches back to the start of its class, so a slice
 * from there would read the tags of every earlier member. */
function ownJsDocBlock(node: ts.Node): string | null {
  const before = ts.getSourceFileOfNode(node).text.slice(0, ts.tokenStartOfNode(node));
  const open = before.lastIndexOf("/**");
  if (open < 0) return null;
  const close = before.indexOf("*/", open + 3);
  return close >= 0 && before.slice(close + 2).trim() === "" ? before.slice(open, close + 2) : null;
}

/** A JSDoc `@return`/`@returns` on a JavaScript function or method: the
 * declaration's OWN documentation names the result. The tags read are the
 * declaration's leading trivia — the span hasExplicitJsDocReturn reads, so
 * the two answers agree. A member's `parent.pos` reaches back to the start
 * of its class (a top-level declaration's to the start of its file), and a
 * slice from there would read every earlier declaration's tags. */
export function documentedJsReturn(node: ts.SignatureDeclaration): boolean {
  return ts.sourceTextRangeMatches(
    ts.getSourceFileOfNode(node),
    node.pos,
    ts.tokenStartOfNode(node),
    /@returns?\b/,
    ts.LEADING_SPAN,
  );
}

/** Whether a return slot's mapped type names a class (or a promise of one):
 * the nominal arm a returned value would have to be an instance of. */
export function returnedSlotIsClass(lowerer: Lowerer, ret: IrType): boolean {
  const value = ret.kind === "promise" ? ret.inner : ret;
  const arms = value.kind === "union" ? (lowerer.unions.get(value.unionId)?.arms ?? []) : [value];
  return arms.some((arm) => arm.kind === "object");
}

/** Whether the value an expression holds is one a checked-dynamic parameter
 * handed in: the parameter itself, a `const` copy of it, a property read off
 * such a value, or a conditional/coalesce of such values. A `new` expression
 * and a call's result are values of their own (the callee builds them). */
function holdsCheckedDynamicValue(
  lowerer: Lowerer,
  expression: ts.Expression,
  parameters: ReadonlyMap<ts.Symbol, ts.ParameterDeclaration>,
  isDynamic: (parameter: ts.ParameterDeclaration) => boolean,
  seen: Set<ts.Symbol>,
): boolean {
  let node = expression;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression;
  if (ts.isIdentifier(node)) {
    const symbol = lowerer.resolveValueSymbol(node);
    if (symbol === null || seen.has(symbol)) return false;
    const parameter = parameters.get(symbol);
    if (parameter !== undefined) return isDynamic(parameter);
    const declarations = symbol.declarations;
    if (declarations.length !== 1) return false;
    const declaration = declarations[0]!;
    if (
      !ts.isVariableDeclaration(declaration) ||
      !ts.isIdentifier(declaration.name) ||
      declaration.type !== undefined ||
      declaration.initializer === undefined
    )
      return false;
    const list = declaration.parent;
    if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0)
      return false;
    seen.add(symbol);
    const derived = holdsCheckedDynamicValue(
      lowerer,
      declaration.initializer,
      parameters,
      isDynamic,
      seen,
    );
    seen.delete(symbol);
    return derived;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    return holdsCheckedDynamicValue(lowerer, node.expression, parameters, isDynamic, seen);
  if (ts.isConditionalExpression(node))
    return (
      holdsCheckedDynamicValue(lowerer, node.whenTrue, parameters, isDynamic, seen) ||
      holdsCheckedDynamicValue(lowerer, node.whenFalse, parameters, isDynamic, seen)
    );
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  )
    return (
      holdsCheckedDynamicValue(lowerer, node.left, parameters, isDynamic, seen) ||
      holdsCheckedDynamicValue(lowerer, node.right, parameters, isDynamic, seen)
    );
  return false;
}

/** Whether a function returns, at least once, a value one of its own
 * parameters with a checked-dynamic slot handed in (directly, through a
 * constant copy, or as a property read off one): the result is whatever the
 * caller passed, which a documented class result does not promise. Returns
 * inside nested functions are not this function's. */
export function returnsCheckedDynamicParameter(
  lowerer: Lowerer,
  node: ts.SignatureDeclaration,
): boolean {
  const parameters = new Map<ts.Symbol, ts.ParameterDeclaration>();
  for (const parameter of node.parameters.nodes) {
    if (!ts.isIdentifier(parameter.name)) continue;
    const symbol = lowerer.resolveValueSymbol(parameter.name);
    if (symbol !== null) parameters.set(symbol, parameter);
  }
  if (parameters.size === 0) return false;
  // The slot shape costs a type mapping per parameter, so each one is asked
  // for only when a returned value names it.
  const dynamicParameters = new Map<ts.ParameterDeclaration, boolean>();
  const isDynamic = (parameter: ts.ParameterDeclaration): boolean => {
    const known = dynamicParameters.get(parameter);
    if (known !== undefined) return known;
    const dynamic = paramShape(lowerer, parameter).type.kind === "dyn";
    dynamicParameters.set(parameter, dynamic);
    return dynamic;
  };
  let dynamic = false;
  const record = (expression: ts.Expression): void => {
    if (!dynamic && holdsCheckedDynamicValue(lowerer, expression, parameters, isDynamic, new Set()))
      dynamic = true;
  };
  const visit = (child: ts.Node): void => {
    if (dynamic) return;
    if (ts.isFunctionLike(child) && child !== node) return;
    if (ts.isReturnStatement(child)) {
      if (child.expression !== undefined) record(child.expression);
      return;
    }
    ts.forEachChild(child, (next) => {
      visit(next);
      return undefined;
    });
  };
  visit(node);
  // A concise arrow body is the return expression itself.
  if (!dynamic && ts.isArrowFunction(node) && !ts.isBlock(node.body)) record(node.body);
  return dynamic;
}

/** One parameter's ParamShape — the shared signature-shaped collection
 * point for function declarations, methods, constructors, and lambdas
 * (generic declarations defer to their call sites, where the resolved
 * types exist; see lowerGenericCall).
 *
 * - `x?: T`: the checker already types the param `T | undefined` under
 *   strictNullChecks, so the ABI type IS that union and the body narrows
 *   with `!== undefined` like any union local.
 * - `x: T = e`: the ABI type is a synthesized `T | undefined` union (the
 *   caller may omit the arg or pass undefined — both trigger the default,
 *   JS-exact); the body sees plain T through the two-local prologue
 *   (declareParams). A single-arm T narrows in the prologue; a UNION T
 *   re-tags through the interned retag helper (the undefined arm is the
 *   one stranded case, unreachable from the else-branch by construction).
 * - `...xs: T[]`: the ABI type is the array; call sites pack the surplus.
 */
/** Whether the parameter's module ships a companion declaration that names
 * a shape for this position: then the declaration is the contract and the
 * implementation's own documented record layout is the storage, not the
 * checked-dynamic widening an inferred JavaScript binding would take. */
function hasDeclaredPublicShape(lowerer: Lowerer, param: ts.ParameterDeclaration): boolean {
  const fn = param.parent;
  if (fn === undefined || !isJsSourceFile(ts.getSourceFileOfNode(param))) return false;
  const declared = lowerer.facts.jsPublicParamShapes(fn);
  if (declared === null) return false;
  const index = ts.isFunctionLike(fn) ? fn.parameters.nodes.indexOf(param) : -1;
  return index >= 0 && declared[index] !== undefined;
}

export function paramShape(lowerer: Lowerer, param: ts.ParameterDeclaration): ParamShape {
  const stage = lowerer.stageSourceType(param.name);
  if (stage) return { type: stage, mode: "required" };
  if (isJsSourceFile(ts.getSourceFileOfNode(param)) && ts.isSetAccessorDeclaration(param.parent))
    return param.initializer !== undefined
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: "required" };
  // A JavaScript parameter among the bindings a for-in head writes keys into
  // (or that stores one) takes checked-dynamic storage in its slot too
  // (analyzeJsForInKeyBindings, analyzeJsWidenedBindings): the loop writes the
  // key through the parameter, and a caller passes whatever Node passes.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !param.dotDotDotToken &&
    ts.isIdentifier(param.name)
  ) {
    const symbol = lowerer.resolveValueSymbol(param.name);
    const widened = symbol === null ? undefined : lowerer.runtimeOptionalBindingTypes.get(symbol);
    // A companion declaration keeps the documented record shape, but a
    // parameter the body writes keeps the checked-dynamic storage that
    // write needs: a valid reassignment stores instead of throwing at the
    // record slot.
    if (
      widened?.kind === "dyn" &&
      (!hasDeclaredPublicShape(lowerer, param) ||
        (symbol !== null && lowerer.jsWidenedBindings.has(symbol)))
    )
      return param.initializer !== undefined
        ? { type: DYN, mode: "omittable", bodyType: DYN }
        : { type: DYN, mode: param.questionToken ? "omittable" : "required" };
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    ts.isConstructorDeclaration(param.parent) &&
    !param.dotDotDotToken &&
    !checkedJsDocumentedParameter(lowerer, param)
  ) {
    // Reflective JavaScript construction can supply values outside the
    // constructor's documented usual types. Retain the actual arguments
    // and apply checked conversions only at operations that need them.
    // In a file TypeScript checks, documented types are enforced like
    // TypeScript annotations.
    return param.initializer
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: param.questionToken ? "omittable" : "required" };
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !param.dotDotDotToken &&
    prototypeAssignedFunction(param.parent) &&
    !checkedJsDocumentedParameter(lowerer, param)
  ) {
    // A prototype method (`C.prototype.m = function (a) {}`) is called
    // through dynamic dispatch, where callers pass whatever they hold. As
    // for constructors, JSDoc in a file TypeScript does not check
    // documents the usual types without constraining callers.
    return param.initializer
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: param.questionToken ? "omittable" : "required" };
  }
  // A JSDoc-typed parameter in a JavaScript file TypeScript does not check:
  // the annotation documents the class a caller usually passes, not a promise
  // about the value. `Color.getRGB(_rgb)` in three.js takes a plain
  // `{ r, g, b }`; a slot typed as the class checks the argument nominally
  // and throws TypeError where Node stores it. Such a parameter takes
  // checked-dynamic storage, and its reads and writes apply the same property
  // rules dynamically. Scalar annotations keep their declared lowering.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !param.dotDotDotToken &&
    (param.type !== undefined ||
      (param.parent !== undefined && /@(?:param|type)\b/.test(ownJsDocBlock(param.parent) ?? "")) ||
      param.initializer !== undefined) &&
    !checkedJsDocumentedParameter(lowerer, param) &&
    jsParameterSlotIsClass(lowerer, param)
  ) {
    return param.initializer !== undefined
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: param.questionToken ? "omittable" : "required" };
  }
  const executor = param.parent;
  const construction = executor?.parent;
  const nativeExecutor =
    executor &&
    (ts.isArrowFunction(executor) || ts.isFunctionExpression(executor)) &&
    ts.isNewExpression(construction) &&
    construction.arguments?.nodes[0] === executor &&
    lowerer.isStdlibGlobal(construction.expression, "Promise");
  if (
    !nativeExecutor &&
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !param.type &&
    !param.dotDotDotToken &&
    !ts.isSetAccessorDeclaration(param.parent) &&
    !documentedParameter(param)
  ) {
    return param.initializer
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: "required" };
  }
  if (
    param.initializer &&
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !param.type &&
    !documentedParameter(param)
  ) {
    return { type: DYN, mode: "omittable", bodyType: DYN };
  }
  // Inferred JS array patterns describe the bindings, not an exact tuple
  // contract. Consume the actual iterable, including surplus elements.
  if (
    ts.isArrayBindingPattern(param.name) &&
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !param.type &&
    !documentedParameter(param)
  ) {
    if (param.dotDotDotToken) return { type: DYN, mode: "dynRest" };
    return param.initializer
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: "required" };
  }
  if (lowerer.checkedCallbackParams.has(param)) {
    if (param.dotDotDotToken) return { type: DYN, mode: "dynRest" };
    return param.initializer
      ? { type: DYN, mode: "omittable", bodyType: DYN }
      : { type: DYN, mode: "required" };
  }
  const namespaceParam = lowerer.namespaceHandlerParamOverrides.get(param);
  if (namespaceParam !== undefined) {
    return { type: namespaceParam, mode: param.questionToken ? "omittable" : "required" };
  }
  if (!ts.isIdentifier(param.name)) {
    // A destructuring pattern parameter — `([label, value]) => ...`,
    // `({ x }) => ...`. The ABI slot carries the SOURCE value (the
    // tuple/array/record itself); the callee prologue desugars the reads
    // through the declaration-destructuring machinery (declareParams →
    // lowerBindingPattern), so the fences inside patterns (computed
    // keys, class-instance sources, union sources) are the declaration
    // fences verbatim. A rest parameter bound to a pattern would need
    // the packing machinery on top — fenced.
    if (param.questionToken) {
      lowerer.unsupported("SC1031", param, "optional destructuring pattern parameters");
    }
    if (param.dotDotDotToken) {
      // A REST parameter bound to a pattern (`(...[[k1, v1]]: [string,
      // number][])`): the ABI packs the surplus arguments into one
      // array exactly like an identifier rest param; the prologue then
      // destructures the packed array through the declaration
      // machinery (declareParams → lowerBindingPattern).
      const type = lowerer.irTypeOf(param.name);
      const tupleRest = type.kind === "record" && lowerer.shapes.get(type.shapeId)?.tuple === true;
      if (type.kind !== "array" && !tupleRest)
        lowerer.badType(param.name, lowerer.typeOf(param.name));
      return { type, mode: "rest" };
    }
    if (param.initializer) {
      // A WHOLE-PATTERN default (`({ x } = { x: 1 }) => ...`): the ABI
      // slot arms the pattern's type with undefined, exactly the
      // identifier-param default below; the callee prologue picks the
      // default when the argument was omitted or undefined, then the
      // pattern destructures the picked value (declareParams).
      const raw = lowerer.irTypeOf(param.name);
      return defaultParameterShape(
        lowerer,
        param,
        jsPropertyTaggedPatternParameter(lowerer, param) ? DYN : raw,
      );
    }
    const raw = lowerer.irTypeOf(param.name);
    // The slot keeps the caller's object when a qualified JSDoc tag
    // documents the pattern's properties (jsPropertyTaggedPatternParameter).
    const tagged = jsPropertyTaggedPatternParameter(lowerer, param) ? DYN : raw;
    return {
      type: lowerer.runtimeOptionalBindingType(param.name, tagged),
      mode: "required",
    };
  }
  if (param.dotDotDotToken) {
    // A JS rest param with no static element type (`(...args)` — any[]):
    // the VARIADIC dyn form. The lifted function takes one trailing dyn
    // ARRAY param the dyn call thunk fills with the call's surplus
    // arguments; the binding is that array (dynRest — funcType marks
    // `rest`, and the value only ever calls through the boxed thunk).
    if (isJsSourceFile(ts.getSourceFileOfNode(param))) {
      const restMapped = lowerer.mapTypeOf(lowerer.typeOf(param.name));

      // Unmapped JS rest parameters use the native variadic checked-value ABI.
      if (restMapped?.kind !== "array") {
        return { type: DYN, mode: "dynRest" };
      }
    }
    // `...args: unknown[]` / `...args: any[]` in TypeScript: the binding is
    // the checked-dynamic array (how `unknown[]` maps everywhere), so the
    // ABI is the JS variadic dyn form above — the function type marks it
    // with `rest` and no typed slot (the type mapper agrees).
    const restTs = lowerer.typeOf(param.name);
    if (isAnyArrayType(restTs, lowerer.checker)) return { type: DYN, mode: "dynRest" };
    const type = lowerer.runtimeOptionalBindingType(param.name, lowerer.irTypeOf(param.name));
    if (type.kind === "dyn") return { type: DYN, mode: "dynRest" };
    // Tuple-typed rest params don't map to an array; generic rest is the
    // generic path's business. Anything non-array here is unmappable.
    if (type.kind !== "array") {
      lowerer.badType(param.name, restTs);
    }
    return { type, mode: "rest" };
  }
  if (param.initializer) {
    const raw = lowerer.irTypeOf(param.name);
    // An optional JS array parameter is a live caller-owned buffer,
    // including typed arrays passed through checked callbacks. Extracting
    // a native array here would copy it and discard element writes.
    if (
      isJsSourceFile(ts.getSourceFileOfNode(param)) &&
      !param.type &&
      (raw.kind === "array" ||
        (raw.kind === "union" &&
          lowerer.unions.get(raw.unionId)?.arms.some((arm) => arm.kind === "array")))
    ) {
      return { type: DYN, mode: "omittable", bodyType: DYN };
    }
    return defaultParameterShape(lowerer, param, raw);
  }
  // A parameter whose type NAMES one of the instantiation's type parameters
  // maps under those bindings, so the same parameter symbol has a different
  // type in each instantiation. Such a parameter takes its own mapped type
  // (widened with undefined only where the promotion table says the slot was
  // promoted), not the type the FIRST instantiation widened. Every other
  // parameter keeps the table's answer — widening it would move a record slot
  // to a union and hide the statements that take one layout out of a generic
  // instance's binding (SC6015). A checked-dynamic storage the analyses
  // registered is the same in every scope and still wins.
  const boundScope = lowerer.typeParamBindings !== null || lowerer.typeParamTsBindings !== null;
  const bindings = lowerer.typeParamBindings;
  const instantiationMapped =
    bindings !== null && namesBoundTypeParameter(lowerer, lowerer.typeOf(param.name), bindings);
  const paramSymbol = boundScope ? lowerer.checker.getSymbolAtLocation(param.name) : undefined;
  const cachedType =
    paramSymbol === undefined ? undefined : lowerer.runtimeOptionalBindingTypes.get(paramSymbol);
  const widenInScope = (t: IrType): IrType =>
    cachedType?.kind === "dyn" ? cachedType : lowerer.runtimeOptionalType(t);
  // The table entry records that an earlier shape of this parameter was
  // promoted to a runtime-optional slot; a parameter the table never widened
  // keeps this instance's mapped type as it is (a Promise executor's resolve
  // and reject are such parameters).
  const scopedType = (t: IrType): IrType => (cachedType === undefined ? t : widenInScope(t));
  let type = instantiationMapped
    ? scopedType(lowerer.irTypeOf(param.name))
    : hasDeclaredPublicShape(lowerer, param)
      ? lowerer.irTypeOf(param.name)
      : lowerer.runtimeOptionalBindingType(param.name, lowerer.irTypeOf(param.name));
  const body = param.parent?.body;
  if (isJsSourceFile(ts.getSourceFileOfNode(param)) && body && type.kind !== "dyn") {
    const symbol = lowerer.checker.getSymbolAtLocation(param.name);
    let acceptsUndefined = false;
    ts.walkPreorder(body, (node) => {
      if (acceptsUndefined || !ts.isBinaryExpression(node)) return;
      const op = node.operatorToken.kind;
      if (
        op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
        op !== ts.SyntaxKind.ExclamationEqualsEqualsToken &&
        op !== ts.SyntaxKind.EqualsEqualsToken &&
        op !== ts.SyntaxKind.ExclamationEqualsToken
      )
        return;
      const checks = (value: ts.Expression, absent: ts.Expression): boolean =>
        ts.isIdentifier(value) &&
        ts.isIdentifier(absent) &&
        absent.text === "undefined" &&
        (lowerer.typeOf(absent).flags & ts.TypeFlags.Undefined) !== 0 &&
        lowerer.checker.getSymbolAtLocation(value) === symbol;
      acceptsUndefined = checks(node.left, node.right) || checks(node.right, node.left);
    });
    // A JavaScript body that handles an absent argument defines a wider
    // contract than its JSDoc's usual value. Checked callers must deliver
    // undefined to that branch rather than reject it at the ABI boundary.
    if (acceptsUndefined)
      type = instantiationMapped
        ? widenInScope(type)
        : lowerer.promoteRuntimeOptionalParameter(param.name, type);
  }
  if (
    type.kind === "func" &&
    !nativeExecutor &&
    isJsSourceFile(ts.getSourceFileOfNode(param)) &&
    !lowerer.bareUndefinedArmedUnion(type)
  ) {
    // JavaScript callers may leave any argument out, whatever its
    // documentation says: the callee then reads undefined. A callable
    // parameter's slot must be able to hold it, so the parameter takes the
    // undefined arm its JSDoc type otherwise lacks (a body that calls the
    // callback reaches the same "not a function" answer Node gives).
    type = instantiationMapped
      ? widenInScope(type)
      : lowerer.promoteRuntimeOptionalParameter(param.name, type);
  }
  if (type.kind === "void") {
    return { type: DYN, mode: param.questionToken ? "omittable" : "required" };
  }
  if (param.questionToken && !lowerer.bareUndefinedArmedUnion(type) && type.kind !== "dyn") {
    // An omitted argument requires an undefined union arm or a native
    // checked-value slot that can hold undefined directly.
    lowerer.unsupported("SC1090", param, `optional parameters of type '${lowerer.fmt(type)}'`);
  }
  return { type, mode: param.questionToken ? "omittable" : "required" };
}

/** A `this` PARAMETER declaration (`function f(this: void, x: {}) ...`)
 * — type-world only: tsc types the receiver with it, callers never pass
 * it, and signature.getParameters() excludes it. The syntactic walks
 * (paramShapes, declareParams) skip it with this predicate so ABI slots
 * and call completion stay aligned with what JS actually passes. */
export function isThisParameter(param: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(param.name) && param.name.text === "this";
}

/** A TypeScript rest parameter bound to a name whose type is a fixed tuple
 * (`...args: [A, B]`, `...args: A` with A bound to a tuple, `...args:
 * Parameters<F>` with F bound): one required shape per position. Call
 * sites and function values see the equivalent fixed signature; the body
 * rebuilds the tuple (declareParams) unless it only forwards it. Null for
 * every other parameter. */
export function restTupleShapes(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
  tsType?: ts.Type,
): ParamShape[] | null {
  if (
    param.dotDotDotToken === undefined ||
    !ts.isIdentifier(param.name) ||
    isJsSourceFile(ts.getSourceFileOfNode(param))
  ) {
    return null;
  }
  const elems = restTupleParamTypes(tsType ?? lowerer.typeOf(param.name), lowerer.typeCtx);
  return elems ? elems.map((type) => ({ type, mode: "required", restTuple: true })) : null;
}

/** ParamShapes for a whole parameter list. */
/** A parameter assigned a Proxy-tainted value keeps checked-dynamic
 * storage: the value is a live Proxy identity (or the record
 * `Proxy.revocable` returned), and converting it into the declared
 * interface/record slot would copy the target. The parameter's ABI changes
 * with it, for the declaration and its call sites alike. */
function proxyTaintedParameter(lowerer: Lowerer, param: ts.ParameterDeclaration): boolean {
  if (!ts.isIdentifier(param.name) || param.dotDotDotToken !== undefined) return false;
  // A class-typed parameter keeps its nominal brand check: widening its ABI
  // for one Proxy call would remove the conversion that rejects a forged
  // plain object for every caller.
  if (lowerer.mapTypeOf(lowerer.typeOf(param.name))?.kind === "object") return false;
  // A parameter DECLARED as a revocable pair carries the live `proxy`
  // member itself: a typed record copy would materialize it at the call.
  if (isRevocablePairType(lowerer, lowerer.typeOf(param.name))) return true;
  const symbol = lowerer.checker.getSymbolAtLocation(param.name);
  if (symbol === undefined) return false;
  return (
    lowerer.proxyTaintedSymbols.has(symbol) ||
    proxyTaintedAssignmentSymbols(lowerer, ts.getSourceFileOfNode(param)).has(symbol)
  );
}

export function paramShapes(
  lowerer: Lowerer,
  params: readonly ts.ParameterDeclaration[],
  signature?: ts.Signature,
  blameOf?: (param: ts.ParameterDeclaration, index: number) => ts.Node,
): ParamShape[] {
  const out: ParamShape[] = [];
  if (!signature) {
    for (const param of params) {
      if (isThisParameter(param)) continue;
      const flattened = restTupleShapes(lowerer, param);
      if (flattened) out.push(...flattened);
      else {
        const shape = lowerer.paramShape(param);
        out.push(
          proxyTaintedParameter(lowerer, param) && shape.mode !== "rest" && shape.mode !== "dynRest"
            ? { ...shape, type: DYN }
            : shape,
        );
      }
    }
    return out;
  }
  const symbols = signature.getParameters();
  const shapeAt = (declParam: ts.ParameterDeclaration, i: number): ParamShape => {
    const stage = lowerer.stageSourceType(declParam.name);
    if (stage) return { type: stage, mode: "required" as const };
    const symbol = symbols[i];
    const tsType = symbol
      ? lowerer.checker.getTypeOfSymbol(symbol)
      : lowerer.typeOf(declParam.name);
    // An any[]/unknown[] parameter of a package instance maps as the
    // checked-dynamic array, the JavaScript fallback's unknown[]: the value
    // is whatever the caller passes, and its length/index still lower. A
    // rest parameter takes the variadic dyn ABI instead — the instance
    // receives its surplus arguments as one dyn array, as the declaration's
    // own shape and the type mapper already do. Published JavaScript
    // packages write both shapes (`...partialArgs: any[]`, `array: any[]`)
    // and these instances are what their call sites reach.
    if (
      declParam.dotDotDotToken &&
      lowerer.mapTypeOf(tsType) === null &&
      (isAnyArrayType(tsType, lowerer.checker) ||
        // A JavaScript rest parameter the checker typed bare `any` (a
        // declaration without an element type) gathers its surplus
        // arguments as one dyn array too; there is no element type to
        // build a typed slot from.
        ((tsType.flags & ts.TypeFlags.Any) !== 0 &&
          isJsSourceFile(ts.getSourceFileOfNode(declParam))))
    ) {
      return { type: DYN, mode: "dynRest" };
    }
    // A call-site instantiation whose concrete argument type does not map
    // is that argument's blocker: name it there, with its concrete type,
    // rather than as the declaration's unbound type parameter.
    if (
      blameOf !== undefined &&
      !isJsSourceFile(ts.getSourceFileOfNode(declParam)) &&
      (tsType.flags & ts.TypeFlags.Any) === 0 &&
      declParam.type !== undefined &&
      mentionsTypeParameter(lowerer, lowerer.checker.getTypeFromTypeNode(declParam.type)) &&
      lowerer.mapTypeOf(tsType) === null
    ) {
      lowerer.badType(blameOf(declParam, i), tsType);
    }
    let mapped = jsOpenObjectType(
      declParam,
      lowerer.runtimeOptionalBindingType(
        declParam.name,
        lowerer.mapTypeOf(tsType) ??
          // A TypeScript instantiation at `any` (a type argument inferred
          // from an untyped value) takes the checked-dynamic slot.
          ((tsType.flags & ts.TypeFlags.Any) !== 0 &&
          !isJsSourceFile(ts.getSourceFileOfNode(declParam))
            ? DYN
            : lowerer.irTypeOf(declParam.name)),
      ),
      lowerer.shapes,
      lowerer.unions,
    );
    // A parameter a Proxy-tainted value is written to holds the live
    // identity, not a checked copy of the target.
    // The JSDoc documents the pattern's properties, not a value the
    // parameter holds (jsPropertyTaggedPatternParameter): the instantiated
    // slot keeps the object the call passes.
    if (jsPropertyTaggedPatternParameter(lowerer, declParam)) mapped = DYN;
    if (proxyTaintedParameter(lowerer, declParam)) mapped = DYN;
    // An instantiation with a literal `undefined` argument (`id(undefined)`
    // binds T = undefined): standalone undefined maps to VOID (the return
    // convention), and a parameter is a value position, so it takes the
    // unit-only slot like a declared `v: undefined` parameter.
    if (mapped?.kind === "void" && isUnitOnlyTsType(tsType)) mapped = unitOnlyUnion(lowerer.unions);
    if (!mapped || mapped.kind === "void")
      lowerer.badType(blameOf?.(declParam, i) ?? declParam.name, tsType);
    if (declParam.dotDotDotToken) {
      if (mapped.kind === "array") return { type: mapped, mode: "rest" };
      // A JavaScript rest parameter, and an `any[]`/`unknown[]` rest, ride
      // the checked-dynamic variadic ABI the declaration path gives them
      // (paramShape's dynRest rule): the instance packs the whole argument
      // list into one dyn array, as the implementation body reads it.
      if (
        isJsSourceFile(ts.getSourceFileOfNode(declParam)) ||
        isAnyArrayType(tsType, lowerer.checker) ||
        mapped.kind === "dyn"
      )
        return { type: DYN, mode: "dynRest" };
      lowerer.badType(blameOf?.(declParam, i) ?? declParam.name, tsType);
    }
    if (declParam.initializer) return defaultParameterShape(lowerer, declParam, mapped);
    // A checked-value slot holds undefined directly, so an omitted
    // argument needs no union arm (paramShape's declared-signature rule;
    // an erased type parameter and a class-implemented interface view
    // both map here).
    if (
      declParam.questionToken &&
      !lowerer.bareUndefinedArmedUnion(mapped) &&
      mapped.kind !== "dyn"
    ) {
      lowerer.unsupported(
        "SC1090",
        declParam,
        `optional parameters of type '${lowerer.fmt(mapped)}'`,
      );
    }
    return { type: mapped, mode: declParam.questionToken ? "omittable" : "required" };
  };
  params.forEach((declParam, i) => {
    const symbol = symbols[i];
    const flattened = restTupleShapes(
      lowerer,
      declParam,
      symbol ? lowerer.checker.getTypeOfSymbol(symbol) : undefined,
    );
    if (flattened) out.push(...flattened);
    else out.push(shapeAt(declParam, i));
  });
  return out;
}

/** A declared type that is (or is a union over) a bare type parameter
 * or an instantiation of a generic alias/interface over type arguments. */
function mentionsTypeParameter(
  lowerer: Lowerer,
  t: ts.Type,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (t.flags & ts.TypeFlags.TypeParameter) return true;
  // A recursive alias (`type Child = string | Child[]`) reaches itself
  // through its own type arguments; a type already on the walk adds nothing.
  if (seen.has(t)) return false;
  seen.add(t);
  const mentions = (part: ts.Type): boolean => mentionsTypeParameter(lowerer, part, seen);
  if (t.isUnionType()) return ts.constituentTypes(t).some(mentions);
  if (t.getAliasTypeArguments().some(mentions)) return true;
  return (
    (t.flags & ts.TypeFlags.Object) !== 0 &&
    ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0 &&
    lowerer.checker.getTypeArguments(t as ts.TypeReference).some(mentions)
  );
}

/** Whether `t` names one of `bound`'s type parameters anywhere: as the type
 * itself, a union or intersection arm, a type argument, a call or construct
 * signature's parameter or return type, or a property's type. A parameter of
 * a type that merely sits in a generic scope (`(item: Column) => void`)
 * names none, and keeps the type it had outside that scope. */
function namesBoundTypeParameter(
  lowerer: Lowerer,
  t: ts.Type,
  bound: ReadonlyMap<ts.Symbol, IrType>,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (t.flags & ts.TypeFlags.TypeParameter) {
    const symbol = t.getSymbol();
    return symbol !== undefined && bound.has(symbol);
  }
  if (seen.has(t)) return false;
  seen.add(t);
  const names = (part: ts.Type): boolean => namesBoundTypeParameter(lowerer, part, bound, seen);
  if (t.isUnionType() || t.isIntersectionType()) return ts.constituentTypes(t).some(names);
  if (t.getAliasTypeArguments().some(names)) return true;
  if ((t.flags & ts.TypeFlags.Object) === 0) return false;
  const object = t as ts.ObjectType;
  if ((object.objectFlags & ts.ObjectFlags.Reference) !== 0)
    return lowerer.checker.getTypeArguments(t as ts.TypeReference).some(names);
  for (const signature of [
    ...lowerer.checker.getCallSignatures(t),
    ...lowerer.checker.getConstructSignatures(t),
  ]) {
    if (names(lowerer.checker.getReturnTypeOfSignature(signature))) return true;
    for (const parameter of signature.getParameters()) {
      if (names(lowerer.checker.getTypeOfSymbol(parameter))) return true;
    }
  }
  for (const property of lowerer.checker.getPropertiesOfType(t)) {
    if (names(lowerer.checker.getTypeOfSymbol(property))) return true;
  }
  return false;
}

/** A default expression may itself yield undefined. Keep that arm in the
 * body and parameter-property storage, including for literal `undefined`
 * and void expressions: the general type mapper represents those as VOID,
 * so checking only a mapped undefinedT erased a valid value without an error.
 * Shared by declared and instantiated signatures, including destructuring. */
function defaultParameterShape(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
  raw: IrType,
): ParamShape {
  if (raw.kind === "dyn") {
    return { type: raw, mode: "omittable", bodyType: raw };
  }
  if (lowerer.bareUndefinedArmedUnion(raw) && param.initializer) {
    const initializer = lowerer.typeOf(param.initializer);
    const parts = initializer.isUnionType() ? ts.constituentTypes(initializer) : [initializer];
    if (parts.some((part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0)) {
      return { type: raw, mode: "omittable", bodyType: raw };
    }
  }
  const bodyType = lowerer.stripUndefinedArm(raw);
  // A parameter whose own type is `null` (`fallback = null` with no
  // annotation): a null-typed binding is held in the `null | undefined`
  // union everywhere else, and the body's binding is that union too. An
  // omitted argument or undefined takes the default; null stays itself.
  if (bodyType.kind === "nullT") {
    const held = lowerer.withUndefinedArm(bodyType);
    return { type: held, mode: "omittable", bodyType: held };
  }
  lowerer.checkDefaultParamBodyType(param, bodyType);
  const abi =
    bodyType.kind === "union"
      ? lowerer.withUndefinedArmOf(bodyType)
      : lowerer.withUndefinedArm(bodyType);
  if (!abi) lowerer.badType(param.name, lowerer.typeOf(param.name));
  return { type: abi, mode: "omittable", bodyType };
}

/** The fences on a defaulted parameter's body type: it becomes the value
 * arm of the synthesized `T | undefined` ABI union, so it must be a valid
 * single arm. Functions, Maps and Sets are valid: the ABI union's test is
 * the prologue's own undefined-tag check (never a user narrowing, which
 * is what keeps containers out of unions with data siblings), so `runner: Runner =
 * defaultRunner` and `skip: Set<string> = new Set()` arm like any ref
 * kind — the nullable-callback union shape, built by the compiler. */
export function checkDefaultParamBodyType(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
  bodyType: IrType,
): void {
  if (
    bodyType.kind === "void" ||
    bodyType.kind === "regex" ||
    bodyType.kind === "dyn" ||
    isUnitType(bodyType)
  ) {
    lowerer.unsupported(
      "SC1090",
      param,
      `parameter default values on '${lowerer.fmt(bodyType)}'-typed parameters`,
    );
  }
}

/** Whether a lambda's OWN signature maps to its completed ABI position for
 * position — the contract its reads carry (mapType spells `x?: T` as the
 * `T | undefined` slot). Two positions can escape the mapped-TYPE
 * comparison in requireExactArityValue: a parameter the checker spells
 * `any` holds the checked-dynamic value that mapType leaves unmapped when
 * its spelling is context-free, and a *contextually* typed lambda's own
 * signature need not be the slot's (a comparator with a surplus optional
 * parameter under a two-parameter slot). */
function lambdaSpellsCompletedAbi(
  lowerer: Lowerer,
  lambda: ts.ArrowFunction | ts.FunctionExpression,
  funcType: IrType,
): boolean {
  if (funcType.kind !== "func" || funcType.rest === true) return false;
  const sigs = lowerer.checker.getCallSignatures(lowerer.typeOf(lambda));
  if (sigs.length !== 1) return false;
  const sig = sigs[0]!;
  const params = sig.getParameters();
  if (params.length !== funcType.params.length) return false;
  for (let i = 0; i < params.length; i++) {
    const pTs = lowerer.checker.getTypeOfSymbol(params[i]!);
    const slot = funcType.params[i]!;
    if ((pTs.flags & ts.TypeFlags.Any) !== 0) {
      if (slot.kind !== "dyn") return false;
      continue;
    }
    const mappedParam = lowerer.mapTypeOf(pTs);
    if (!mappedParam || !typeEquals(mappedParam, slot)) return false;
  }
  const retTs = lowerer.checker.getReturnTypeOfSignature(sig);
  if ((retTs.flags & ts.TypeFlags.Any) !== 0) return funcType.ret.kind === "dyn";
  const mappedRet = lowerer.mapTypeOf(retTs);
  return mappedRet !== null && typeEquals(mappedRet, funcType.ret);
}

/** Whether `node` is the value of a property (or a method) of an object
 * literal whose own contextual type is `any`. */
function memberOfAnyLiteral(lowerer: Lowerer, node: ts.Node): boolean {
  let member: ts.Node = node;
  if (!ts.isMethodDeclaration(member)) {
    while (member.parent !== undefined && ts.isParenthesizedExpression(member.parent))
      member = member.parent;
    const property = member.parent;
    if (
      property === undefined ||
      !ts.isPropertyAssignment(property) ||
      property.initializer !== member
    )
      return false;
    member = property;
  }
  const literal = member.parent;
  if (literal === undefined || !ts.isObjectLiteralExpression(literal)) return false;
  const context = lowerer.checker.getContextualType(literal);
  return context !== undefined && (context.flags & ts.TypeFlags.Any) !== 0;
}

/** funcSlotAdaptable for a slot the checker types: calls through it pass
 * its declared parameters (function-adapters.ts, THE RULE). */
function declaredSlotAdaptable(
  lowerer: Lowerer,
  value: IrType & { kind: "func" },
  slot: IrType & { kind: "func" },
  blame: ts.Node,
): boolean {
  return lowerer.withDeclaredCallList(() => funcSlotAdaptable(lowerer, value, slot, locOf(blame)));
}

/** DECISION (docs/ir.md): function VALUES carry one completed native ABI.
 * Optional/default parameters appear as literal `T | undefined` slots;
 * typed rest parameters appear as one trailing typed-array slot plus the
 * typed-rest marker that makes indirect call sites pack source arguments.
 * A value is admitted only where its target type projects to that same
 * completed signature. */
export function requireExactArityValue(
  lowerer: Lowerer,
  blame: ts.Node,
  contextual: ts.Expression | null,
  shapes: readonly ParamShape[],
  funcType: IrType,
): void {
  // dynRest params ride the boxed thunk (JS arity — no completed-ABI
  // spelling exists or is needed); they don't gate the value form.

  // Omittable checked-value slots also keep their declared param type (no
  // synthesized union), so every func-type spelling of the signature
  // already matches and short calls through the value complete with the
  // native undefined value (omittedArgFor).
  if (
    shapes.every(
      (s) =>
        s.mode === "required" ||
        s.mode === "dynRest" ||
        s.mode === "arguments" ||
        (s.mode === "omittable" && s.type.kind === "dyn"),
    )
  ) {
    return;
  }
  // The type the value FLOWS under must spell the completed ABI: the
  // contextual (target) type when one exists, otherwise the expression's
  // OWN inferred type — the unannotated-const case (`const f = (x = 5) =>
  // ...`), where every later read types the value by that inference and
  // optional/defaulted params spell their `T | undefined` slots (mapType's
  // completed-signature contract), so omitted trailing args complete with
  // the undefined arm like any direct call.
  const target = contextual ? lowerer.checker.getContextualType(contextual) : undefined;
  const mapped = target
    ? lowerer.mapTypeOf(target)
    : contextual
      ? lowerer.mapTypeOf(lowerer.typeOf(contextual))
      : null;
  if (mapped && typeEquals(mapped, funcType)) return;
  // A signature that can be called with a different number of arguments
  // (an optional, defaulted or rest parameter) reads its actual argument
  // list from the hidden "arguments" array (appendArgumentsParameter), and
  // no checked signature spells that array in its parameter list. A value
  // that stays checked-dynamic keeps it: the boxed call thunk fills the
  // array with exactly the arguments its caller passed, so
  // `arguments.length` answers the call. A typed slot cannot, because its
  // own parameter list carries no array, and keeps the refusal.
  if (
    funcType.kind === "func" &&
    funcType.argumentsAll === true &&
    (mapped === null || mapped.kind === "dyn") &&
    canBoxFuncIntoDyn(
      funcType,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    return;
  // A lambda whose OWN signature already spells the completed ABI is a
  // value: every read of it types it that way, and its slot converts it
  // (the surplus-parameter and undefined-arm adapters). The mapped-type
  // comparison above misses two such lambdas — one whose `any` parameter
  // mapType leaves unmapped (`(a: any, b: any, loose?: boolean) => number`
  // beside a two-parameter slot), and one whose signature is wider than
  // the contextual slot it is written under.
  if (
    contextual !== null &&
    (ts.isArrowFunction(contextual) || ts.isFunctionExpression(contextual)) &&
    lambdaSpellsCompletedAbi(lowerer, contextual, funcType)
  ) {
    return;
  }
  // An 'any' slot (`C.prototype.m = function (a, b) {…}` through an
  // untyped receiver), or a slot whose type maps to a checked-dynamic
  // value (a member of a literal lowered with a generic function's type
  // parameters erased), boxes the value into a checked-dynamic function:
  // the box completes omitted arguments with undefined and checks every
  // argument into the completed ABI, so any boxable signature passes.
  if (
    target !== undefined &&
    ((target.flags & ts.TypeFlags.Any) !== 0 || mapped?.kind === "dyn") &&
    canBoxFuncIntoDyn(
      funcType,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    return;
  }
  // A member of an object literal that is itself written under an 'any'
  // slot (an options record handed to an untyped function): the checker
  // gives the member no contextual type, and the literal is a
  // checked-dynamic object whose members box like the 'any' slot above.
  if (
    target === undefined &&
    memberOfAnyLiteral(lowerer, contextual ?? blame) &&
    canBoxFuncIntoDyn(
      funcType,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    return;
  }
  // An object-literal METHOD has no contextual type of its own: the
  // literal's contextual type names the member slot it fills. An
  // overloaded member's slot holds its erased function, which spells the
  // completed parameters of an implementation like `m(a?: string)`.
  if (
    contextual === null &&
    ts.isMethodDeclaration(blame) &&
    blame.parent !== undefined &&
    ts.isObjectLiteralExpression(blame.parent) &&
    (ts.isIdentifier(blame.name) || ts.isStringLiteral(blame.name))
  ) {
    const literalType = lowerer.checker.getContextualType(blame.parent);
    const member = literalType
      ? lowerer.checker.getPropertyOfType(literalType, blame.name.text)
      : undefined;
    let slot = member ? lowerer.memberSlotTypeOf(lowerer.checker.getTypeOfSymbol(member)) : null;
    // A literal contextualized by an INDEX SIGNATURE (`Record<string,
    // Handler>`) names no member for the method: its slot is the index
    // signature's value type.
    if (!slot && literalType) {
      const index = lowerer.checker.getIndexInfosOfType(literalType)[0];
      if (index) slot = lowerer.memberSlotTypeOf(index.type);
    }
    if (slot && typeEquals(slot, funcType)) return;
    // The slot may pass parameters the method's completed ABI cannot take
    // verbatim (a required narrower interface parameter where the method
    // declares `ctx?: Ctx`, completing to `Ctx | undefined`): the slot
    // coercion adapts the pair like any other function value.
    // The slot is the member's declared type: calls through it pass its
    // parameters (function-adapters.ts, THE RULE).
    if (
      slot?.kind === "func" &&
      funcType.kind === "func" &&
      declaredSlotAdaptable(lowerer, funcType, slot, blame)
    )
      return;
    // An UNCONTEXTUALIZED literal's own inferred type is what every later
    // read of the member spells, and it is built from the method's own
    // completed signature (mapType's completed-signature contract), so the
    // method's own completed type is its slot.
    if (!slot) {
      const own = lowerer.mapTypeOf(lowerer.typeOf(blame));
      if (own && typeEquals(own, funcType)) return;
    }
  }
  // A union-typed slot (`runner || defaultRunner` under a
  // `CommandRunner | undefined` context): the value can only inhabit
  // the union's one func arm — judge by it.
  let mappedFn: IrType | null =
    mapped?.kind === "union"
      ? (() => {
          const arms =
            lowerer.unions.get(mapped.unionId)?.arms.filter((a) => a.kind === "func") ?? [];
          return arms.length === 1 ? arms[0]! : null;
        })()
      : mapped;
  // A contextual type that maps to something non-functional (`picked ||
  // defaultRunner` — tsc's contextual answer for the rhs is not the
  // slot): judge by the expression's OWN completed type; the slot's
  // coercion still enforces (or adapts) the flow it lands in.
  if (mappedFn?.kind !== "func" && contextual) {
    const ownType = lowerer.typeOf(contextual);
    mappedFn =
      lowerer.mapTypeOf(ownType) ??
      (isJsSourceFile(ts.getSourceFileOfNode(contextual))
        ? dynFallbackType(lowerer, contextual, ownType)
        : null);
  }
  if (mappedFn && typeEquals(mappedFn, funcType)) return;
  // A target signature that agrees on the completed parameters and
  // differs only by RETURNING the structural spawnSync-result record
  // (the CommandRunner shape): the slot coercion bridges with the
  // interned runner-value adapter, so the value passes here.
  if (
    mappedFn?.kind === "func" &&
    funcType.kind === "func" &&
    lowerer.spawnResFnAdapterPlan(funcType, mappedFn) !== null
  ) {
    return;
  }
  // A typed-rest function in a slot with fixed parameters (`log(...m:
  // string[])` into `(m: string) => void`): the slot coercion's packing
  // adapter collects the slot's arguments into the rest array.
  if (
    mappedFn?.kind === "func" &&
    funcType.kind === "func" &&
    restPackingAdapterFits(lowerer, funcType, mappedFn)
  ) {
    return;
  }
  // A signature the slot's coercion adapts without a trap-only path: an
  // extra trailing OPTIONAL parameter the slot never passes (forwarded as
  // undefined, JavaScript's surplus-argument rule) or a parameter pair the
  // adapter converts (a required narrower interface parameter against the
  // value's `Ctx | undefined` completed slot).
  // The slot judged here is the checker's own type for the position, a
  // declared one; the conversion at the site the value lands in decides
  // again, for the slot it really has.
  if (
    mappedFn?.kind === "func" &&
    funcType.kind === "func" &&
    declaredSlotAdaptable(lowerer, funcType, mappedFn, blame)
  ) {
    return;
  }
  // An uncontextualized npm-static implementation function can still
  // have a declaration-backed completed ABI: the package's .d.ts
  // projection supplies the body-facing parameter/return types while
  // the shipped JavaScript's own inferred type remains wider (`any`
  // callback fields are the common case). lambdaSignature has already
  // constructed and validated that concrete ABI, and every eventual
  // storage/call site independently checks it. Admit the value at birth;
  // do not make the unprojected JS inference veto its authored surface.
  if (
    target === undefined &&
    contextual !== null &&
    (ts.isArrowFunction(contextual) || ts.isFunctionExpression(contextual)) &&
    npmStaticPackageOfPath(ts.getSourceFileOfNode(contextual).fileName) !== null
  ) {
    return;
  }

  lowerer.unsupported(
    "SC1090",
    blame,
    "functions with optional or defaulted parameters as values, except where the " +
      "target type spells the completed signature with required parameters " +
      "(a '(x?: T) => R' function flows into a '(x: T | undefined) => R' slot, " +
      "and a package/'any' slot takes any natively representable signature; " +
      "otherwise call the function directly)",
  );
}

export function collectSignature(lowerer: Lowerer, decl: ts.FunctionDeclaration): void {
  lowerer.collectDeferring(
    () => declSymbolOf(lowerer, decl),
    () => lowerer.collectSignatureInner(decl),
  );
}

export function collectSignatureInner(lowerer: Lowerer, decl: ts.FunctionDeclaration): void {
  // The one legal nameless declaration form is `export default function
  // () {}` — its symbol is the module's default export (declSymbolOf)
  // and it registers under the synthetic "%default" spelling.
  if (!decl.name && declSymbolOf(lowerer, decl) === undefined) {
    lowerer.unsupported("SC1090", decl, "anonymous function declarations");
  }
  // A body-less declaration is type-world and lowers to NOTHING: an
  // OVERLOAD SIGNATURE when an implementation shares the symbol (the
  // implementation's own collection registers the one real ABI — tsc
  // resolved every call site against the signatures, and the
  // implementation's parameter types are supersets by the
  // overload-compatibility rules, so calls flow through that ABI), or an
  // AMBIENT `declare function` nothing defines (references compile to
  // Node's ReferenceError at the use site — the `declare const` /
  // ambient-namespace undefRead stance, ambientUndefinedFnSymbolOf).
  if (!decl.body) return;
  // A MIXIN function (`function M(Base: T) { return class extends Base
  // {…} }`) has no callable signature of its own — its return type is a
  // per-call class, so calls instantiate per site (lower-mixins.ts) and
  // nothing ever dispatches through an ABI. Recognized here so the
  // declaration neither registers a broken signature nor lowers as a
  // body (run()/discover() skip by the same test). Generic mixins still
  // register their generic signature below: non-mixin-shaped calls
  // degrade to the generic machinery's own per-site fences.
  if (!decl.typeParameters?.nodes && mixinFnShapeOf(lowerer, decl)) return;
  const isAsync = decl.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
  const isGenerator = decl.asteriskToken !== undefined;
  if (decl.typeParameters?.nodes) {
    // Generic async composes: each monomorphized instance is an async
    // IrFunction like any other — its own spawn wrapper, its body
    // returning the resolved promise's inner (lowerGenericInstance).
    lowerer.collectGenericSignature(decl);
    return;
  }
  // IMPLICIT-ANY monomorphization (npm-static JS): a function whose
  // signature carries bindable untyped params registers like a generic
  // declaration — no ABI of its own, one instance per call-site type
  // tuple (generic-functions.ts). Everything that
  // routes generic declarations (direct calls, namespace/CJS member
  // calls, value references) resolves it through genericFnsBySymbol
  // unchanged.
  if (implicitMonoFile(ts.getSourceFileOfNode(decl)) && !isAsync && !isGenerator) {
    const implicit = implicitAnyParamSymbolsOf(lowerer, decl);
    if (implicit) {
      const nameText = decl.name?.text ?? "%default";
      const symbol = declSymbolOf(lowerer, decl);
      if (!symbol) lowerer.unsupported("SC1090", decl, "this function form");
      lowerer.genericFnsBySymbol.set(symbol, {
        decl,
        baseName: nameText,
        qualifiedName: lowerer.qualify(
          ts.getSourceFileOfNode(decl),
          nsPathPrefix(lowerer, decl) + nameText,
        ),
        typeParams: [],
        instances: new Map(),
        implicitParams: implicit,
      });
      return;
    }
  }

  const params = lowerer.paramShapes(decl.parameters.nodes);
  // The zero-parameter declaration retains its dynRest ABI; value
  // functions use the full arguments slot even with no named parameters.
  appendArgumentsParameter(
    lowerer,
    decl,
    params,
    decl.parameters.nodes.length > 0 ? "arguments" : "dynRest",
  );
  const nameBlame: ts.Node = decl.name ?? decl;
  let returnType = lowerer.declaredReturnType(decl, nameBlame);
  // A JavaScript generator whose inferred return the checker leaves `any`
  // (it delegates to itself: `yield* walkTree(sub)`) is still a generator:
  // its channels are checked-dynamic values.
  if (isGenerator && returnType.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(decl))) {
    returnType = {
      kind: "generator",
      ...(isAsync ? { async: true as const } : {}),
      yieldT: DYN,
      retT: DYN,
      nextT: DYN,
    };
  }
  if (isAsync && !isGenerator && returnType.kind !== "promise") {
    lowerer.badType(nameBlame, lowerer.typeOf(nameBlame));
  }
  if (isGenerator && (returnType.kind !== "generator" || (returnType.async === true) !== isAsync)) {
    lowerer.badType(nameBlame, lowerer.typeOf(nameBlame));
  }

  if (!isAsync && !isGenerator) returnType = layoutReturnType(lowerer, decl, returnType);
  const symbol = declSymbolOf(lowerer, decl);
  if (!symbol) lowerer.unsupported("SC1090", decl, "this function form");
  lowerer.fnSigsBySymbol.set(symbol, {
    // Namespace-nested functions carry the namespace path (nsPathPrefix)
    // so `namespace A { export function f }` and a top-level `f` never
    // collide. The anonymous default export takes the synthetic
    // "%default" spelling ('%' cannot appear in a user identifier).
    name: lowerer.qualify(
      ts.getSourceFileOfNode(decl),
      nsPathPrefix(lowerer, decl) + (decl.name?.text ?? "%default"),
    ),
    params,
    returnType,
    isAsync,
    ...(isGenerator && returnType.kind === "generator"
      ? { generator: generatorMeta(lowerer, returnType) }
      : {}),
  });
}

/** `arguments` as the argumentsList of `fn.apply(thisArg, arguments)` where
 * `apply` resolves to the standard library's Function.prototype.apply: the
 * call reads the list's length and elements and never writes through it,
 * so the object never escapes to another holder. */
function applyArgumentsListUse(lowerer: Lowerer, id: ts.Identifier): boolean {
  const call = id.parent;
  if (!ts.isCallExpression(call) || call.arguments.nodes.length !== 2) return false;
  if (call.arguments.nodes[1] !== id) return false;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined) return false;
  if (callee.name.text !== "apply") return false;
  const symbol = lowerer.checker.getSymbolAtLocation(callee.name);
  const declarations = symbol?.declarations;
  if (declarations === undefined || declarations.length === 0) return false;
  return declarations.every((d) => lowerer.isStdlibFile(d.getSourceFile()));
}

/** Arrows inherit arguments. Ordinary JS functions receive a hidden
 * array unless a declared rest parameter already owns that contract.
 * Class methods are strict; other parameterized forms require ES modules
 * because sloppy-mode arguments alias named parameters, unless the body
 * cannot observe that aliasing (argumentsAliasingUnobservable).
 *
 * A TYPED function receives the same hidden array when its callers can pass
 * a different number of arguments than the declaration names: an optional,
 * defaulted or rest parameter makes `arguments.length` vary per call, and a
 * fixed-arity signature is the only one whose count folds to a constant
 * (property-access.ts). The array holds every argument the caller passed,
 * so `arguments.length` answers the call itself rather than the declared
 * parameter count. */
function appendArgumentsParameter(
  lowerer: Lowerer,
  node: ts.SignatureDeclaration,
  shapes: ParamShape[],
  mode: "arguments" | "dynRest",
): void {
  if (
    !(
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node)
    ) ||
    !bodyReadsArguments(node)
  )
    return;
  const typed = !isJsSourceFile(ts.getSourceFileOfNode(node));
  if (typed) {
    // Typed sources stay zero-cost for a fixed-arity signature: its count is
    // the declared count (property-access.ts folds it). Only a parameter
    // that can be absent makes the count a per-call fact. The array follows
    // every declared slot, a rest array or the flattened positions of a
    // tuple rest included (declareParams binds those first).
    if (
      !node.parameters.nodes.some(
        (param) => param.questionToken || param.initializer || param.dotDotDotToken,
      )
    )
      return;
  } else if (shapes.some((s) => s.mode === "rest" || s.mode === "dynRest")) return;
  // A typed rest spelled `any[]` or `unknown[]` is a checked-dynamic pack
  // that already holds every argument the call passed, so the body's
  // `arguments` is that pack (declareFunctionArguments clones it) and no
  // second trailing array is appended: the variadic value's ABI the
  // checked-dynamic layer fills carries one.
  if (shapes.some((s) => s.mode === "dynRest")) return;
  // The array is a copy of the call's arguments, so a sloppy-mode function
  // whose `arguments` would alias its parameters keeps the refusal, typed
  // or not.
  if (node.parameters.nodes.length > 0 || ts.isMethodDeclaration(node)) {
    const classMethod =
      ts.isMethodDeclaration(node) &&
      (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent));
    if (
      !classMethod &&
      !isNodeEsmFile(ts.getSourceFileOfNode(node), lowerer.program) &&
      !unmappedArguments(node) &&
      !argumentsAliasingUnobservable(node, (id) => applyArgumentsListUse(lowerer, id))
    ) {
      lowerer.unsupported(
        "SC1090",
        node,
        "parameterized 'arguments' outside an ES module (sloppy-mode parameter aliases)",
        undefined,
        "sloppy-arguments",
      );
    }
  }
  shapes.push({ type: DYN, mode: typed ? "arguments" : mode });
}

/** Whether `arguments` inside `node` is Node's unmapped object: strict code
 * (a 'use strict' prologue on the file or an enclosing function, or a class
 * body) or a non-simple parameter list (defaults, rest, destructuring). Its
 * elements then never alias the parameters, which is the ES module case. */
function unmappedArguments(node: ts.SignatureDeclaration): boolean {
  if (
    node.parameters.nodes.some(
      (p) =>
        p.initializer !== undefined || p.dotDotDotToken !== undefined || !ts.isIdentifier(p.name),
    )
  )
    return true;
  const useStrict = (statements: readonly ts.Statement[]): boolean => {
    for (const statement of statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression))
        return false;
      if (statement.expression.text === "use strict") return true;
    }
    return false;
  };
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return true;
    if (ts.isFunctionLike(n) && n.body && ts.isBlock(n.body) && useStrict(n.body.statements.nodes))
      return true;
    if (ts.isSourceFile(n)) return useStrict(n.statements.nodes);
  }
  return false;
}

/** Signature checks + param shapes + IR func type for any lambda-like
 * node. The func type's params are the ABI types: optional/default params
 * become `T | undefined`, and typed rest becomes one packed-array slot.
 * requireExactArityValue decides whether that completed ABI may escape. */
export function lambdaSignature(
  lowerer: Lowerer,
  node:
    | ts.ArrowFunction
    | ts.FunctionExpression
    | ts.FunctionDeclaration
    | ts.MethodDeclaration
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration,
): { shapes: ParamShape[]; funcType: IrType & { kind: "func" } } {
  if (!node.body) lowerer.unsupported("SC1090", node, "function overload signatures");
  // A parameterless function expression forwarding its `arguments`,
  // asserted to a fixed signature: that signature is its ABI.
  if (typedArgumentsCandidate(node) && !node.typeParameters?.nodes.length) {
    const origin = { contextual: false };
    const target = typedArgumentsTarget(lowerer, node, origin);
    if (target) {
      const shapes = typedArgumentsShapes(target);
      lowerer.typedArgumentsLambdas.add(node);
      // Written into a declared slot, the function is a variadic function
      // stored under that slot's signature (function-adapters.ts, THE RULE).
      if (origin.contextual) lowerer.noteVariadicStore(node, target);
      return { shapes, funcType: funcTypeFromParamShapes(shapes, target.ret) };
    }
  }
  // A JS replacement of a native stream's write method receives the
  // actual call tuple, including overloads and omitted arguments. Node's
  // contextual overload signature cannot define this closure's ABI.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(node)) &&
    !node.type &&
    (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
    node.parameters.nodes.every(
      (param) => !param.type && !param.dotDotDotToken && !param.initializer,
    ) &&
    ts.isBinaryExpression(node.parent) &&
    node.parent.right === node &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.parent.left) &&
    node.parent.left.name.text === "write" &&
    lowerer.isStdlibMember(node.parent.left)
  ) {
    const receiver = lowerer.lowerExpr(node.parent.left.expression);
    if (receiver.type.kind === "dyn") {
      const shapes: ParamShape[] = node.parameters.nodes.map(() => ({
        type: DYN,
        mode: "required",
      }));
      // `arguments` holds the call's own tuple: a console line passes one
      // or two arguments whatever the replacement declares.
      appendArgumentsParameter(lowerer, node, shapes, "arguments");
      return { shapes, funcType: funcTypeFromParamShapes(shapes, DYN) };
    }
  }
  // A callback whose arguments arrive as the runtime produced them, wider
  // than its contextual overload says (dns.lookup's callback when the
  // options are only known at run time: the address is a string or an
  // address list): every parameter binds as a checked-dynamic value.
  // Rest parameters keep their packing and optional or defaulted ones stay
  // omittable (the prologue applies a default to an undefined argument).
  // The slot discards the result, so a sync callback returns void and an
  // async one keeps its promise.
  if (lowerer.dynParamLambdas.has(node)) {
    const shapes: ParamShape[] = node.parameters.nodes
      .filter((param) => !isThisParameter(param))
      .map((param) =>
        param.dotDotDotToken
          ? { type: DYN, mode: "dynRest" }
          : param.initializer
            ? { type: DYN, mode: "omittable", bodyType: DYN }
            : { type: DYN, mode: param.questionToken ? "omittable" : "required" },
      );
    appendArgumentsParameter(lowerer, node, shapes, "arguments");
    const isAsync = node.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
    const ret = isAsync ? lowerer.declaredReturnType(node, node) : VOID;
    return { shapes, funcType: funcTypeFromParamShapes(shapes, ret) };
  }
  if (node.typeParameters?.nodes && !lowerer.erasingLambdas.has(node)) {
    // Generic function-like forms monomorphize only where a static home
    // exists: top-level generic function declarations, generic methods
    // (class and object-literal), and module-scope never-reassigned
    // bindings initialized with a generic arrow/function expression —
    // all collected before this path. Everything else lambda-shaped
    // (arguments, IIFEs, default exports, nested declarations) has no
    // per-instantiation story and stays out.
    lowerer.unsupported(
      "SC1090",
      node,
      ts.isMethodDeclaration(node)
        ? "generic methods"
        : ts.isFunctionDeclaration(node)
          ? "generic nested functions (only top-level generic function declarations are supported)"
          : "generic arrow/function expressions outside a never-reassigned module-scope binding (only `const f = <T>(x: T) => ...` bindings and top-level generic function declarations monomorphize)",
    );
  }
  const shapes = lowerer.paramShapes(node.parameters.nodes);
  // Error-first callbacks captured by native filesystem adapters receive
  // the selected runtime overload. Ambient contextual inference can pick
  // the string overload even when options request a Buffer.
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isCallExpression(node.parent) &&
    node.parent.arguments.nodes.at(-1) === node
  ) {
    const builtin = ts.isPropertyAccessExpression(node.parent.expression)
      ? lowerer.builtinMemberOf(node.parent.expression)
      : ts.isIdentifier(node.parent.expression)
        ? lowerer.builtinImportOf(node.parent.expression)
        : null;
    if (
      builtin?.module === "fs" &&
      builtin.member !== "rename" &&
      builtinModuleFnOf(lowerer, builtin.module, builtin.member)?.fn === "fs.callbackCall"
    ) {
      for (let index = 0; index < shapes.length; index++) {
        if (!node.parameters.nodes[index]?.type) {
          shapes[index]!.type = DYN;
          if (shapes[index]!.bodyType) shapes[index]!.bodyType = DYN;
        }
      }
    }
  }
  // A concise arrow over an h2-only stream/session call (`() =>
  // req.stream.destroy()`): the call ALWAYS throws on this lowering
  // (stream is undefined — the streamUndefCall precedent), so the body
  // is throw-only and the declared return type (ServerHttp2Stream,
  // unmappable) must not decide the ABI — void, the `never` stance.
  //
  // A VOID contextual slot discards the lambda's result (TS's
  // void-returning assignability rule), so an unannotated sync lambda's
  // ABI is void whatever its body infers. Deciding that BEFORE
  // declaredReturnType keeps an inferred return that has no lowering
  // from fencing on a value nobody reads: `handlers.push(() =>
  // process.off(signal, handler))` infers `Process` (the chained-result
  // type of `off`) against a `() => void` element. The decision itself
  // is the one the adoption block below takes for mappable inferred
  // returns, so this only changes programs that do not compile today.
  //
  // A lambda RETURNED from the function being lowered flows into that
  // function's result type, which OBSERVES its value — the checker's void
  // contextual type at such a site comes from an outer assignment target
  // that would discard the enclosing function's own result. So the void
  // adoption below must not fire there: `{ on: (h) => () => seen.push("y") }`
  // against a `(h) => void` field types the inner arrow `() => number`
  // (its own type) while its contextual type is the discarded `() => void`,
  // and the outer arrow's result is the `() => number` that must return it.
  const returnedValue = returnedIntoValueSlot(lowerer, node);
  // The contextual signature is looked up at most once per lambda: both
  // this decision and the adoption block below need it, and the checker
  // call is not free in a compile this hot.
  let ctxSigsMemo: readonly ts.Signature[] | undefined;
  const contextualSigs = (): readonly ts.Signature[] => {
    if (ctxSigsMemo === undefined) {
      const ctxType = lowerer.checker.getContextualType(node);
      ctxSigsMemo = ctxType
        ? lowerer.checker.getCallSignatures(lowerer.checker.getNonNullableType(ctxType))
        : [];
    }
    return ctxSigsMemo;
  };
  let ret =
    ts.isArrowFunction(node) && !ts.isBlock(node.body) && isStreamUndefCallExpr(lowerer, node.body)
      ? VOID
      : // A lambda written into a checked-dynamic member answers what its
        // body answers: the member's storage is checked-dynamic, so the
        // function object keeps its own value, as Node's does. The typed
        // slot's `void` would drop it (jsDynStoredLambda).
        (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
          jsDynStoredLambda(lowerer, node)
        ? DYN
        : (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
            !returnedValue &&
            voidContextualSlot(lowerer, node, contextualSigs)
          ? VOID
          : lowerer.declaredReturnType(node, node);

  ret = lowerer.runtimeOptionalFunctionReturnType(node, ret);
  // A documented return in a JavaScript file TypeScript does not check: the
  // JSDoc names the class the function usually answers, not a promise about
  // what this body returns (`Color.getRGB` in three answers the plain object
  // it was handed). A class-typed result slot converts a returned
  // checked-dynamic value nominally and throws where Node answers it, so the
  // result is checked-dynamic. Scalar, unit, generator and promise framings
  // keep their shape (a promise keeps its arms and takes a dynamic payload).
  if (
    isJsSourceFile(ts.getSourceFileOfNode(node)) &&
    !lowerer.checkedJsFile(ts.getSourceFileOfNode(node)) &&
    documentedJsReturn(node) &&
    returnedSlotIsClass(lowerer, ret)
  ) {
    ret = ret.kind === "promise" ? { ...ret, inner: DYN } : DYN;
  }
  // The same for a result the checker INFERRED from one of the function's own
  // parameters (`getRGB(target) { return target; }` infers Color): the
  // parameter's slot is checked-dynamic, so the function answers whatever the
  // caller passed and the result slot follows it.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(node)) &&
    !lowerer.checkedJsFile(ts.getSourceFileOfNode(node)) &&
    returnedSlotIsClass(lowerer, ret) &&
    returnsCheckedDynamicParameter(lowerer, node)
  ) {
    ret = DYN;
  }
  // A contextually-typed arrow/function EXPRESSION whose slot signature
  // returns a composite type the inferred return doesn't spell adopts
  // the slot's return as its ABI: `(n) => work()` (inferring Promise<void>) against
  // an `(n) => Promise<void> | void` field must RETURN that union — the
  // body's returns coerce into it per return site (arm values wrap;
  // width-coercible records rebuild into their arm — the runJobs
  // `{ data, id }` literal against `Buffer | string | GeneratedOutput`),
  // a void body's implicit completion becomes the undefined arm, and the
  // closure VALUE matches the slot exactly (no runtime re-tag exists for
  // func returns). tsc vetted the assignability — a return the coercion
  // path can't carry fences per site with its own actionable message.
  // ASYNC lambdas adopt through the promise: an inferred Promise<record>
  // against a Promise<union> slot returns the union promise (the fiber's
  // returns coerce; the spawn-wrapper ABI still returns a promise).

  // Array and record returns also need the destination during literal
  // construction: a callback building IrStmt[] must wrap each element at
  // that recursive layout instead of first inferring narrower arrays.
  const isAsyncLike =
    !ts.isMethodDeclaration(node) &&
    node.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;
  const innerRet = isAsyncLike && ret.kind === "promise" ? ret.inner : ret;
  // Union-inferred returns adopt too (a mixed-return body inferring a
  // SUB-union of the slot's union — adopting is a no-op when the two

  // A synchronous object-literal method adopts its slot's return the same
  // way: its slot is the property of that name on the literal's
  // contextual type. A literal under `satisfies` keeps its own type (the
  // constraint is only checked), so its methods keep their inferred
  // returns: callers of the value see those, not the constraint's.
  const literalMethod =
    ts.isMethodDeclaration(node) &&
    ts.isObjectLiteralExpression(node.parent) &&
    !node.asteriskToken &&
    node.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) !== true &&
    !isSatisfiesOperand(node.parent);
  if (
    ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      (!isAsyncLike || ret.kind === "promise")) ||
    literalMethod
  ) {
    // The slot's signature: the contextual type stripped of its nullish
    // parts (an OPTIONAL callback field's context is the whole
    // `(...) | undefined` union) with exactly one call signature — and
    // declared in USER code: stdlib callback slots (flatMap's
    // `U | readonly U[]`, sort comparators) have intrinsic lowerings
    // that inspect the INFERRED type, so they must not widen.
    let ctxSigs: readonly ts.Signature[];
    if (literalMethod && ts.isMethodDeclaration(node) && node.parent) {
      const methodCtx = objectLiteralMethodSlot(lowerer, node, node.parent);
      ctxSigs = methodCtx
        ? lowerer.checker.getCallSignatures(lowerer.checker.getNonNullableType(methodCtx))
        : [];
    } else {
      ctxSigs = contextualSigs();
    }
    const ctxDecl = ctxSigs.length === 1 ? ctxSigs[0]!.declaration : undefined;
    const ctxRetRaw =
      ctxDecl && !ts.getSourceFileOfNode(ctxDecl).isDeclarationFile
        ? lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(ctxSigs[0]!))
        : null;
    // An async lambda always produces a promise, so a slot returning a
    // promise-armed union (`Promise<R | void> | R | void`, `Promise<void>
    // | void`) is met through that promise arm: its payload is the ABI.
    const ctxPromiseArm =
      isAsyncLike && ctxRetRaw?.kind === "union"
        ? lowerer.unions.get(ctxRetRaw.unionId)?.arms.filter((arm) => arm.kind === "promise")
        : undefined;
    const ctxRet =
      isAsyncLike && ctxRetRaw?.kind === "promise"
        ? ctxRetRaw.inner
        : ctxPromiseArm?.length === 1 && ctxPromiseArm[0]!.kind === "promise"
          ? ctxPromiseArm[0]!.inner
          : ctxRetRaw;
    // A TypeScript variadic lambda (`(...args) => handler(...args)`) in a
    // checked-dynamic variadic slot returning `unknown` adopts that result
    // too: rest closures have no function-value adapter, so the closure
    // must match the slot's ABI exactly.
    const dynVariadicSlot =
      ctxRet?.kind === "dyn" &&
      !isJsSourceFile(ts.getSourceFileOfNode(node)) &&
      shapes.some((shape) => shape.mode === "dynRest");
    if (
      dynVariadicSlot ||
      ((ctxRet?.kind === "union" || ctxRet?.kind === "array" || ctxRet?.kind === "record") &&
        (innerRet.kind !== "void" ||
          (ctxRet.kind === "union" && lowerer.armTag(ctxRet.unionId, UNDEFINED_T) >= 0)))
    ) {
      ret = isAsyncLike ? { kind: "promise", inner: ctxRet! } : ctxRet!;
    }
    // A VOID slot discards the callback's result (TS's void-returning
    // assignability rule; JS ignores the value), so an UNANNOTATED
    // sync lambda adopts void regardless of what its body infers —
    // `() => socket.destroy()` infers Socket (destroy returns `this`
    // for chaining) but the error-listener slot never looks. Stdlib
    // slots included: no intrinsic lowering inspects an inferred
    // return where its own declared slot is void. Async lambdas stay
    // out (the spawn-wrapper ABI must still return a promise), and an
    // explicit return annotation keeps its word. So does the property
    // value of an object literal whose contextual type maps to a
    // checked-dynamic slot or to no lowered type (such as an EventTarget
    // listener union): that literal's record is typed by its own inferred
    // properties, so the field keeps the inferred return and can be read
    // back and called (`{ handleEvent: (e) => count++ }` passed as a
    // listener still returns the count from `.handleEvent(e)`). A literal
    // lowered against a declared record type takes that type's void field.
    const literal =
      ts.isPropertyAssignment(node.parent) &&
      node.parent.initializer === node &&
      ts.isObjectLiteralExpression(node.parent.parent)
        ? node.parent.parent
        : null;
    const literalSlot = literal ? lowerer.checker.getContextualType(literal) : undefined;
    const literalType =
      literalSlot !== undefined
        ? lowerer.mapTypeOf(lowerer.checker.getNonNullableType(literalSlot))
        : null;
    const inferredLiteral =
      literalSlot !== undefined && (literalType === null || literalType.kind === "dyn");
    if (
      !literalMethod &&
      !isAsyncLike &&
      !returnedValue &&
      !node.type &&
      !inferredLiteral &&
      ret.kind !== "void" &&
      ctxSigs.length === 1 &&
      !(ts.isMethodDeclaration(node) ? false : jsDynStoredLambda(lowerer, node)) &&
      !!(lowerer.checker.getReturnTypeOfSignature(ctxSigs[0]!).flags & ts.TypeFlags.Void) &&
      !(
        (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
        finallyObservesResult(lowerer, node)
      )
    ) {
      ret = VOID;
    }
  }
  ret = lowerer.contextualFunctionReturns.get(node) ?? ret;
  appendArgumentsParameter(lowerer, node, shapes, "arguments");
  const funcType = funcTypeFromParamShapes(shapes, ret);
  return { shapes, funcType };
}

/** Whether the object literal `literal` is the operand of a `satisfies`
 * expression, directly or as a property value of literals that are. */
function isSatisfiesOperand(literal: ts.Node): boolean {
  let n: ts.Node | undefined = literal;
  while (n !== undefined) {
    const parent: ts.Node | undefined = n.parent;
    if (parent === undefined) return false;
    if (ts.isParenthesizedExpression(parent)) n = parent;
    else if (ts.isPropertyAssignment(parent) && parent.initializer === n) n = parent.parent;
    else return ts.isSatisfiesExpression(parent) && parent.expression === n;
  }
  return false;
}

/** Whether `node` — an unannotated, synchronous arrow or function
 * expression — sits in a contextual VOID slot: a single call signature
 * returning void. The slot discards whatever the body produces, so the
 * closure's ABI is void regardless of the body's inferred type (see the
 * ABI decision in lambdaSignature). An object-literal property keeps the
 * inferred return: that literal is typed by its own properties, and the
 * field can be read back and called. Async lambdas keep their promise,
 * generators keep theirs, and an explicit return annotation keeps its
 * word. */
function voidContextualSlot(
  lowerer: Lowerer,
  node: ts.ArrowFunction | ts.FunctionExpression,
  contextualSigs: () => readonly ts.Signature[],
): boolean {
  if (node.type) return false;
  if (node.asteriskToken) return false;
  if (node.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword))
    return false;
  if (
    ts.isPropertyAssignment(node.parent) &&
    node.parent.initializer === node &&
    ts.isObjectLiteralExpression(node.parent.parent)
  )
    return false;
  // An assignment stores the function VALUE, and JavaScript's function
  // object keeps its own return type: only a call through the `void` slot
  // discards the result, which is what the slot's signature says. Node
  // answers the value to any other caller (a checked-dynamic read of the
  // member, a later `typeof`), so the lambda keeps its inferred return. The
  // store still adapts a value the slot cannot carry, exactly as an object
  // literal's property (above) does.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(node)) &&
    ts.isBinaryExpression(node.parent) &&
    node.parent.right === node &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return false;
  const sigs = contextualSigs();
  return (
    sigs.length === 1 &&
    (lowerer.checker.getReturnTypeOfSignature(sigs[0]!).flags & ts.TypeFlags.Void) !== 0 &&
    !finallyObservesResult(lowerer, node)
  );
}

/** A JavaScript lambda written into a member of a binding whose storage is
 * checked-dynamic (`Internals.d.f = function () { …; return v; }`): the
 * member holds the function object, and JavaScript's function object keeps
 * the value its body answers — only a call through a `void`-typed slot
 * discards it. The lambda therefore answers a checked-dynamic result, which
 * the dynamic storage carries (lower-calls.ts reads it back). */
function jsDynStoredLambda(
  lowerer: Lowerer,
  node: ts.ArrowFunction | ts.FunctionExpression,
): boolean {
  if (!isJsSourceFile(ts.getSourceFileOfNode(node))) return false;
  // The stored VALUE is the lambda, or the object literal it is a property
  // of (however deeply nested: `d = { f: function () { … } }`).
  let value: ts.Node = node;
  let parent = value.parent;
  while (
    parent !== undefined &&
    ts.isPropertyAssignment(parent) &&
    parent.initializer === value &&
    ts.isObjectLiteralExpression(parent.parent)
  ) {
    value = parent.parent;
    parent = value.parent;
  }
  if (parent === undefined || lowerer.jsWidenedBindings.size === 0) return false;
  // The value goes into a binding the preflight widened: either a member of
  // one (`o.f = function () { …; return v; }`) or the binding's own
  // initializer (`var o = { f: function () { …; return v; } }`), whose
  // literal the checked-dynamic storage keeps as written.
  let root: ts.Node;
  if (ts.isVariableDeclaration(parent) && parent.initializer === value) {
    if (!ts.isIdentifier(parent.name)) return false;
    root = parent.name;
  } else if (
    ts.isBinaryExpression(parent) &&
    parent.right === value &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    let target: ts.Node = parent.left;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target))
      return false;
    root = target.expression;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root))
      root = root.expression;
    while (ts.isParenthesizedExpression(root)) root = root.expression;
  } else return false;
  if (!ts.isIdentifier(root)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(root);
  return symbol !== undefined && lowerer.jsWidenedBindings.has(symbol);
}

/** Whether `node` is the callback of a promise's `finally` and may return a
 * promise or a thenable. The library types that callback `() => void`, but
 * `finally` waits for what it returns and rejects with its rejection, so
 * such a callback keeps its own result. One that returns a plain value is
 * the discarded result the void slot describes. */
function finallyObservesResult(
  lowerer: Lowerer,
  node: ts.ArrowFunction | ts.FunctionExpression,
): boolean {
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.arguments.nodes[0] !== node) return false;
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access) || access.name.text !== "finally") return false;
  if (!lowerer.isStdlibMember(access)) return false;
  const signature = lowerer.checker.getSignatureFromDeclaration(node);
  return (
    signature !== undefined &&
    mayResolveThroughThen(lowerer, lowerer.checker.getReturnTypeOfSignature(signature))
  );
}

/** Whether `node` is the expression of a `return` in the function being
 * lowered, and that function's result is a function type promising a
 * value (`() => number`, not `() => void`). Such a lambda's value reaches
 * the caller of the enclosing function, so its own return type is kept
 * even when the checker's contextual type for it is `void` (see the ABI
 * decision in lambdaSignature). */
function returnedIntoValueSlot(lowerer: Lowerer, node: ts.Node): boolean {
  let parent: ts.Node | undefined = node.parent;
  while (parent !== undefined && ts.isParenthesizedExpression(parent)) parent = parent.parent;
  if (parent === undefined || !ts.isReturnStatement(parent) || !parent.expression) return false;
  const result = lowerer.ctx.returnType;
  return result.kind === "func" && result.ret.kind !== "void";
}

/** The type of the property an object-literal method fills on the
 * literal's contextual type; undefined when the literal has no contextual
 * type or the method has a computed name. */
function objectLiteralMethodSlot(
  lowerer: Lowerer,
  node: ts.MethodDeclaration,
  literal: ts.Node,
): ts.Type | undefined {
  if (!ts.isIdentifier(node.name) && !ts.isStringLiteral(node.name)) return undefined;
  const literalType = lowerer.checker.getContextualType(literal);
  if (!literalType) return undefined;
  const property = lowerer.checker.getPropertyOfType(
    lowerer.checker.getNonNullableType(literalType),
    node.name.text,
  );
  return property ? lowerer.checker.getTypeOfSymbol(property) : undefined;
}
