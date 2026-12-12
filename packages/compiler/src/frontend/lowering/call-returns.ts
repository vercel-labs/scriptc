/* Whether a direct call's result can be a regex match array: a function the
 * program declares whose return expressions can carry one, directly or
 * through a binding, a parameter, or a forwarder. A regex split result
 * returned from a `string[]` function keeps its unmatched capture groups'
 * undefined at the call site this way, instead of the result falling back to
 * the element ABI alone.
 *
 * A function returning a parameter is decided at the call: the parameter is
 * bound to the call's argument expression (evaluated in the caller's scope),
 * so a split passed in and returned keeps the fact, directly or through a
 * local alias. A callee that is a const alias of another function follows
 * the alias to the function it names.
 *
 * The walk reads expression kinds and binding initializers only: it never
 * evaluates array contents or maps a type, so a return expression with a
 * deeply nested type cannot recurse through the type mapper. The function's
 * return expressions are cached per function.
 *
 * This module reads only the AST and symbol resolvers, and imports the
 * binding-source index the element scan uses; it imports nothing from the
 * lowering. */

import * as ts from "../ts7/adapter.js";
import { bindingSourceFacts } from "./binding-sources.js";

type Resolve = (ident: ts.Identifier) => ts.Symbol | null | undefined;
type SymbolAt = (node: ts.Node) => ts.Symbol | undefined;
type IsCaptureArray = (node: ts.Expression) => boolean;

/** An argument expression bound to a parameter, with the environment the
 * expression was written in (the caller's). */
interface BoundArgument {
  readonly expression: ts.Expression;
  readonly env: Environment | null;
}

/** The call's values for one function body: parameter symbol -> the
 * argument expression the call supplied. */
interface Environment {
  readonly arguments: ReadonlyMap<ts.Symbol, BoundArgument>;
}

const byFunction = new WeakMap<ts.Node, readonly ts.Expression[]>();

/** The most analysis steps one program's capture queries may take before the
 * walk answers "may be a capture array". An unmodelled write could have
 * stored one, so a capped answer only widens the checks a program keeps. */
const MAX_ANALYSIS_STEPS = 200_000;

/** One program's capture-return analysis. */
export interface CaptureReturnsAnalyzer {
  /** Whether the call's result can be a regex match array. */
  callReturnsCaptureArray(call: ts.CallExpression | ts.NewExpression): boolean;
  /** Whether the binding `ident` names can hold a regex match array. */
  bindingMayBeCapture(ident: ts.Identifier): boolean;
}

/** Builds the analysis a program shares across its queries: a callee reached
 * through many paths with the same argument shape is analysed once. */
export function createCaptureReturns(
  resolve: Resolve,
  symbolAt: SymbolAt,
  isCaptureArray: IsCaptureArray,
): CaptureReturnsAnalyzer {
  return new CaptureReturns(resolve, symbolAt, isCaptureArray);
}

/** Whether the call's result can be a regex match array. `resolve` reads an
 * identifier's value symbol, `symbolAt` any node's symbol (a method name),
 * and `isCaptureArray` tells whether an expression itself builds one (a
 * regex split, `exec` or `match`). */
export function callReturnsCaptureArray(
  resolve: Resolve,
  symbolAt: SymbolAt,
  isCaptureArray: IsCaptureArray,
  call: ts.CallExpression | ts.NewExpression,
): boolean {
  // A constructor builds its instance; it returns no array value here.
  if (!ts.isCallExpression(call)) return false;
  return createCaptureReturns(resolve, symbolAt, isCaptureArray).callReturnsCaptureArray(call);
}

/** Whether the local binding `ident` names can hold a regex match array:
 * its declaration's initializer, an assignment the scan models, a parameter
 * bound to the call's argument, or a value that came through a forwarder. */
export function bindingMayBeCapture(
  resolve: Resolve,
  symbolAt: SymbolAt,
  isCaptureArray: IsCaptureArray,
  ident: ts.Identifier,
): boolean {
  return createCaptureReturns(resolve, symbolAt, isCaptureArray).bindingMayBeCapture(ident);
}

class CaptureReturns {
  constructor(
    private readonly resolve: Resolve,
    private readonly symbolAt: SymbolAt,
    private readonly isCaptureArray: IsCaptureArray,
  ) {}

  /** (callee, argument shape) pairs a query already found a capture in. A
   * positive answer does not depend on the path that found it, so later
   * calls with the same arguments reuse it. */
  private readonly carried = new Set<string>();
  private readonly environmentShapes = new WeakMap<Environment, number>();
  private readonly nodeIds = new WeakMap<ts.Node, number>();
  private readonly symbolIds = new WeakMap<ts.Symbol, number>();
  /** Interned shape keys, by their small canonical key. */
  private readonly shapeKeys = new Map<string, number>();
  private nextNodeId = 1;
  private nextSymbolId = 1;
  private nextShapeId = 1;
  /** Analysis steps left before the walk answers conservatively. */
  private stepsLeft = MAX_ANALYSIS_STEPS;

  callReturnsCaptureArray(call: ts.CallExpression | ts.NewExpression): boolean {
    if (!ts.isCallExpression(call)) return false;
    return this.callLikeReturnsCapture(call, null, new Set());
  }

  bindingMayBeCapture(ident: ts.Identifier): boolean {
    return this.valueMayBeCapture(ident, null, new Set());
  }

  /** Spends one analysis step; true once the budget is exhausted. */
  private overBudget(): boolean {
    if (this.stepsLeft > 0) {
      this.stepsLeft--;
      return false;
    }
    return true;
  }

  /** Interns a small canonical shape key, returning its bounded id. */
  private internShape(key: string): number {
    let id = this.shapeKeys.get(key);
    if (id === undefined) {
      id = this.nextShapeId++;
      this.shapeKeys.set(key, id);
    }
    return id;
  }

  /** The shape id of the value `expression` names in `env`: a parameter
   * substitutes the argument the caller passed, an identifier is the
   * binding it names (so the same argument at two call sites has one shape),
   * and any other expression is the node itself. The id stays small; no
   * caller environment is copied into it. -1 once the budget is spent. */
  private valueShape(expression: ts.Expression, env: Environment | null): number {
    return this.valueShapeSeen(expression, env, new Set());
  }

  private valueShapeSeen(
    expression: ts.Expression,
    env: Environment | null,
    seen: Set<ts.Symbol>,
  ): number {
    if (this.overBudget()) return -1;
    const e = withoutTypeWrappers(expression);
    if (ts.isIdentifier(e)) {
      const symbol = this.resolve(e);
      if (symbol === null || symbol === undefined) return this.internShape(`?${this.nodeId(e)}`);
      const bound = env?.arguments.get(symbol);
      if (bound !== undefined) return this.valueShapeSeen(bound.expression, bound.env, seen);
      // A const local alias names the value it aliases, so the same value
      // reached through an alias and directly has one shape.
      const declaration = symbol.valueDeclaration;
      if (
        !seen.has(symbol) &&
        declaration !== undefined &&
        ts.isVariableDeclaration(declaration) &&
        ts.isVariableDeclarationList(declaration.parent) &&
        (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
        declaration.initializer !== undefined
      ) {
        seen.add(symbol);
        const resolved = this.valueShapeSeen(declaration.initializer, env, seen);
        if (resolved >= 0) return resolved;
      }
      return this.internShape(`s${this.symbolId(symbol)}`);
    }
    return this.internShape(`n${this.nodeId(e)}`);
  }

  /** The id of one call's binding shape: parameter symbol to value shape,
   * interned so equal shapes share one id and building one is charged to the
   * budget. -1 once the budget is spent. */
  private shapeOf(env: Environment | null): number {
    if (env === null || env.arguments.size === 0) return 0;
    const cached = this.environmentShapes.get(env);
    if (cached !== undefined) return cached;
    if (this.overBudget()) return -1;
    const parts: string[] = [];
    for (const [symbol, bound] of env.arguments) {
      const shape = this.valueShape(bound.expression, bound.env);
      if (shape < 0) return -1;
      parts.push(`${this.symbolId(symbol)}=${shape}`);
    }
    parts.sort();
    const id = this.internShape(parts.join(","));
    this.environmentShapes.set(env, id);
    return id;
  }

  private nodeId(node: ts.Node): number {
    let id = this.nodeIds.get(node);
    if (id === undefined) {
      id = this.nextNodeId++;
      this.nodeIds.set(node, id);
    }
    return id;
  }

  private symbolId(symbol: ts.Symbol): number {
    let id = this.symbolIds.get(symbol);
    if (id === undefined) {
      id = this.nextSymbolId++;
      this.symbolIds.set(symbol, id);
    }
    return id;
  }

  /** A call or construction: every function it can reach, with the call's
   * arguments bound to their parameters. */
  private callLikeReturnsCapture(
    call: ts.CallExpression | ts.NewExpression,
    env: Environment | null,
    visited: Set<ts.Node | string>,
  ): boolean {
    const callees = this.functionValues(call.expression, env, new Set());
    if (callees.unknown) return true;
    const args = call.arguments?.nodes ?? [];
    return callees.values.some((fn) =>
      this.returnsCapture(fn, this.argumentsOf(fn, args, env), visited),
    );
  }

  valueMayBeCapture(
    node: ts.Expression,
    env: Environment | null,
    visited: Set<ts.Node | string>,
  ): boolean {
    if (this.overBudget()) return true;
    const e = withoutTypeWrappers(node);
    if (this.isCaptureArray(e)) return true;
    if (ts.isConditionalExpression(e))
      return (
        this.valueMayBeCapture(e.whenTrue, env, visited) ||
        this.valueMayBeCapture(e.whenFalse, env, visited)
      );
    if (ts.isBinaryExpression(e)) {
      const operator = e.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.QuestionQuestionToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.CommaToken
      )
        return (
          this.valueMayBeCapture(e.left, env, visited) ||
          this.valueMayBeCapture(e.right, env, visited)
        );
      return false;
    }
    if (ts.isArrayLiteralExpression(e))
      return e.elements.nodes.some(
        (element) =>
          ts.isSpreadElement(element) && this.valueMayBeCapture(element.expression, env, visited),
      );
    if (ts.isIdentifier(e)) {
      const symbol = this.resolve(e);
      const bound =
        symbol === null || symbol === undefined ? undefined : env?.arguments.get(symbol);
      // A parameter reads the argument the call passed, evaluated in the
      // caller's scope; a local alias of it expands the same way.
      if (bound !== undefined) return this.valueMayBeCapture(bound.expression, bound.env, visited);
      // The same local identifier appears in one function body under every
      // call's environment; the visit is per argument shape, so a second call
      // with different arguments still reads its own values (a returned local
      // alias of a parameter included).
      const shape = this.shapeOf(env);
      if (shape < 0) return true;
      const visitKey = `i${this.nodeId(e)}:${shape}`;
      if (visited.has(visitKey)) return false;
      visited.add(visitKey);
      const sources = bindingSourceFacts(this.resolve, e);
      if (sources === null) return false;
      // A write the sources cannot model may store a match array.
      if (sources.unknown) return true;
      return sources.values.some((value) => this.valueMayBeCapture(value, env, visited));
    }
    if (ts.isCallExpression(e) || ts.isNewExpression(e))
      return this.callLikeReturnsCapture(e, env, visited);
    return false;
  }

  private returnsCapture(
    fn: ts.FunctionLikeDeclaration,
    env: Environment | null,
    visited: Set<ts.Node | string>,
  ): boolean {
    if (this.overBudget()) return true;
    const shape = this.shapeOf(env);
    if (shape < 0) return true;
    const key = `${this.nodeId(fn)}:${shape}`;
    if (this.carried.has(key)) return true;
    // Suppress one (callee, argument shape) path, not the callee: two return
    // branches that call the same helper with different arguments each carry
    // their own facts.
    if (visited.has(key)) return false;
    visited.add(key);
    const result = returnExpressions(fn).some((value) =>
      this.valueMayBeCapture(value, env, visited),
    );
    if (result) this.carried.add(key);
    return result;
  }

  /** The function values `expression` can name. `unknown` when a binding can
   * hold a value this walk cannot name (an unmodelled write), so the call
   * may reach a function whose return the walk cannot see. */
  private functionValues(
    expression: ts.Expression,
    env: Environment | null,
    seen: Set<ts.Symbol>,
  ): { values: ts.FunctionLikeDeclaration[]; unknown: boolean } {
    const e = withoutParens(expression);
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { values: [e], unknown: false };
    if (ts.isIdentifier(e)) {
      const symbol = this.resolve(e);
      const bound =
        symbol === null || symbol === undefined ? undefined : env?.arguments.get(symbol);
      if (bound !== undefined) return this.functionValues(bound.expression, bound.env, seen);
      if (symbol === null || symbol === undefined || seen.has(symbol))
        return { values: [], unknown: false };
      seen.add(symbol);
      const sources = bindingSourceFacts(this.resolve, e);
      if (sources !== null) {
        if (sources.unknown) return { values: [], unknown: true };
        const values: ts.FunctionLikeDeclaration[] = [];
        let unknown = false;
        for (const value of sources.values) {
          const nested = this.functionValues(value, env, seen);
          values.push(...nested.values);
          unknown ||= nested.unknown;
        }
        return { values, unknown };
      }
      return this.declarationValues(symbol.valueDeclaration, env, seen);
    }
    if (ts.isPropertyAccessExpression(e))
      return this.declarationValues(this.symbolAt(e.name)?.valueDeclaration, env, seen);
    return { values: [], unknown: false };
  }

  /** The functions a declaration names: itself when it is a function, or
   * the functions its initializer names (`const alias = fn`). */
  private declarationValues(
    declaration: ts.Node | undefined,
    env: Environment | null,
    seen: Set<ts.Symbol>,
  ): { values: ts.FunctionLikeDeclaration[]; unknown: boolean } {
    if (declaration === undefined) return { values: [], unknown: false };
    if (
      ts.isFunctionDeclaration(declaration) ||
      ts.isFunctionExpression(declaration) ||
      ts.isArrowFunction(declaration) ||
      ts.isMethodDeclaration(declaration)
    )
      return { values: declaration.body === undefined ? [] : [declaration], unknown: false };
    if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined)
      return this.functionValues(declaration.initializer, env, seen);
    if (ts.isParameter(declaration) && declaration.initializer !== undefined)
      return this.functionValues(declaration.initializer, env, seen);
    return { values: [], unknown: false };
  }

  /** The call's argument expressions under each parameter symbol, evaluated
   * in the caller's `env`. Rest and destructured parameters are not bound:
   * the walk reads no value through them. */
  private argumentsOf(
    fn: ts.FunctionLikeDeclaration,
    args: readonly ts.Expression[],
    env: Environment | null,
  ): Environment {
    const bound = new Map<ts.Symbol, BoundArgument>();
    const parameters = fn.parameters.nodes;
    for (let i = 0; i < parameters.length; i++) {
      const parameter = parameters[i]!;
      if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken !== undefined) continue;
      const argument = args[i];
      if (argument === undefined || ts.isSpreadElement(argument)) continue;
      const symbol = this.resolve(parameter.name);
      if (symbol !== null && symbol !== undefined) bound.set(symbol, { expression: argument, env });
    }
    return { arguments: bound };
  }
}

/** Every expression the function can return: its return statements, and an
 * expression-bodied arrow's body. Nested functions and classes return their
 * own values. */
function returnExpressions(fn: ts.FunctionLikeDeclaration): readonly ts.Expression[] {
  const cached = byFunction.get(fn);
  if (cached !== undefined) return cached;
  const body = fn.body;
  const values: ts.Expression[] = [];
  if (body === undefined) {
    // nothing
  } else if (!ts.isBlock(body)) {
    values.push(body);
  } else {
    const visit = (node: ts.Node): void => {
      if (node !== body && ts.isFunctionLike(node)) return;
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return;
      if (ts.isReturnStatement(node)) {
        if (node.expression !== undefined) values.push(node.expression);
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
  }
  byFunction.set(fn, values);
  return values;
}

function withoutParens(expression: ts.Expression): ts.Expression {
  let value = expression;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  return value;
}

/** Parentheses, an `as`/`satisfies` wrapper and a non-null assertion leave
 * the value as it is. */
function withoutTypeWrappers(expression: ts.Expression): ts.Expression {
  let value = expression;
  for (;;) {
    if (ts.isParenthesizedExpression(value)) value = value.expression;
    else if (ts.isAsExpression(value)) value = value.expression;
    else if (ts.isSatisfiesExpression(value)) value = value.expression;
    else if (ts.isNonNullExpression(value)) value = value.expression;
    else return value;
  }
}
