/* `new.target`. Compiled code has no invocation record, but inside a class
 * constructor `new.target` is always the class of the object under
 * construction: a compiled `new` allocates the instance with its concrete
 * class before any constructor of the chain runs, and every constructor of
 * the chain receives that instance as `this`. The program's class
 * hierarchy is closed, so the value is a static dispatch over the
 * constructor's class and its descendants: the deepest class the instance
 * is an instance of is its exact class.
 *
 * The checker rejects `new.target` in methods, accessors, static blocks and
 * field initializers. Plain functions (constructible in JavaScript) keep
 * the refusal. */
import * as ts from "../ts7/adapter.js";
import { withoutParentheses } from "../outer-expressions.js";
import { extendsElementOf } from "../heritage-elements.js";
import { BOOL, STRING, type IrExpr, type IrType, type SrcLoc } from "../../ir/ir.js";
import { dynUndefinedExpr, varRef } from "../../ir/build.js";
import { locOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";
import type { ClassInfo } from "./lower-classes.js";
import { classValueRef, perEvaluationClass } from "./lower-classes.js";

export function isNewTarget(node: ts.Node): node is ts.MetaProperty {
  return (
    ts.isMetaProperty(node) &&
    node.keywordToken === ts.SyntaxKind.NewKeyword &&
    node.name.text === "target"
  );
}

/** Where `new.target` is bound: a class constructor, or a plain function
 * (refused). */
type Binding =
  | { kind: "constructor"; declaration: ts.ConstructorDeclaration }
  | { kind: "function" };

function bindingOf(node: ts.Node): Binding {
  for (let p = node.parent; p !== undefined; p = p.parent) {
    if (ts.isArrowFunction(p)) continue;
    if (ts.isConstructorDeclaration(p)) return { kind: "constructor", declaration: p };
    if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return { kind: "function" };
  }
  return { kind: "function" };
}

interface Dispatch {
  info: ClassInfo;
  /** The constructor's descendants, deepest first, then its class. A
   * generic family stands for its instantiations, also those that later
   * bodies instantiate: its interval holds them all. */
  classes: ClassInfo[];
  self: IrExpr | null;
}

function depth(info: ClassInfo): number {
  let d = 0;
  for (let c = info.base; c; c = c.base) d++;
  return d;
}

/** The function-local classes of the program that extend a class. */
function functionLocalSubclasses(lowerer: Lowerer): ts.ClassLikeDeclaration[] {
  let found = lowerer.functionLocalSubclasses;
  if (found === undefined) {
    const classes: ts.ClassLikeDeclaration[] = [];
    for (const sf of lowerer.moduleOrder)
      ts.walkPreorder(sf, (node) => {
        if (
          (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
          baseExpressionOf(node) !== undefined &&
          perEvaluationClass(node)
        )
          classes.push(node);
      });
    lowerer.functionLocalSubclasses = found = classes;
  }
  return found;
}

function baseExpressionOf(node: ts.ClassLikeDeclaration): ts.Expression | undefined {
  let base = extendsElementOf(node)?.expression;
  while (base !== undefined && ts.isParenthesizedExpression(base)) base = base.expression;
  return base;
}

/** Whether the class `node` extends the class of `info` (for an
 * instantiation, its family), directly or through other classes, as far as
 * its `extends` clauses name classes. */
function derivesFrom(
  lowerer: Lowerer,
  node: ts.ClassLikeDeclaration,
  info: ClassInfo,
  seen: Set<ts.Node>,
): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  const base = baseExpressionOf(node);
  const name =
    base === undefined
      ? undefined
      : ts.isIdentifier(base)
        ? base
        : ts.isPropertyAccessExpression(base)
          ? base.name
          : undefined;
  let symbol = name === undefined ? undefined : lowerer.checker.getSymbolAtLocation(name);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  if (symbol === undefined) return false;
  const named = lowerer.classBySymbol.get(symbol);
  if (named !== undefined)
    return (
      named === info ||
      named === info.genericInstance?.family ||
      lowerer.isSubclassOf(named.def.name, info.def.name)
    );
  // A class lowering has not collected: through its declaration.
  for (const declaration of symbol.declarations) {
    let cls: ts.Node | undefined = declaration;
    if (ts.isVariableDeclaration(cls)) {
      cls = cls.initializer;
      while (cls !== undefined && ts.isParenthesizedExpression(cls)) cls = cls.expression;
    }
    if (
      cls !== undefined &&
      (ts.isClassDeclaration(cls) || ts.isClassExpression(cls)) &&
      derivesFrom(lowerer, cls, info, seen)
    )
      return true;
  }
  return false;
}

/** `node`'s name, quoted, for diagnostics. */
function localClassName(node: ts.ClassLikeDeclaration): string {
  if (node.name) return `'${node.name.text}'`;
  const parent = node.parent;
  return parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
    ? `'${parent.name.text}'`
    : "a class expression";
}

/** The classes `new.target` can denote in the constructor being lowered,
 * or null after a diagnostic. */
function dispatchOf(lowerer: Lowerer, expr: ts.MetaProperty): Dispatch | null {
  const binding = bindingOf(expr);
  if (binding.kind !== "constructor") return null;
  const info = lowerer.currentClass;
  const cls = binding.declaration.parent;
  if (!info || (info.decl !== null && info.decl !== cls)) {
    lowerer.unsupported(
      "SC1090",
      expr,
      "'new.target' in this constructor (its class has no lowering here)",
    );
    return null;
  }
  // An instantiation's subclasses can also be instantiations of generic
  // subclasses of its family (`class G<T> extends Box<T>` under Box<number>).
  const family = info.genericInstance?.family;
  const descendants: ClassInfo[] = [];
  for (const other of lowerer.classes.values()) {
    if (other === info) continue;
    if (
      lowerer.isSubclassOf(other.def.name, info.def.name) ||
      (family !== undefined &&
        other.generic !== undefined &&
        other !== family &&
        lowerer.isSubclassOf(other.def.name, family.def.name))
    )
      descendants.push(other);
  }
  descendants.sort((a, b) => depth(b) - depth(a));
  const classes = [...descendants, info];
  for (const c of classes) {
    if (c.localClass) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `'new.target' where '${c.def.jsName ?? c.def.name}' is a function-local class (each evaluation creates a new class)`,
      );
      return null;
    }
  }
  // Lowering collects a function-local class with the body declaring it,
  // which may come after this constructor.
  for (const local of functionLocalSubclasses(lowerer)) {
    if (!derivesFrom(lowerer, local, info, new Set())) continue;
    lowerer.unsupported(
      "SC1090",
      expr,
      `'new.target' where ${localClassName(local)} is a function-local class (each evaluation creates a new class)`,
    );
  }
  let self: IrExpr | null = null;
  if (classes.length > 1) {
    const thisLocal = lowerer.resolveThis(expr);
    if (!thisLocal || thisLocal.type.kind !== "object") {
      lowerer.unsupported(
        "SC1090",
        expr,
        "'new.target' where the constructor's 'this' has no class representation",
      );
      return null;
    }
    self = varRef(thisLocal.id, thisLocal.type, locOf(expr));
  }
  return { info, classes, self };
}

/** A conditional chain selecting `arm(D)` for the exact class D of the
 * instance under construction. */
function select(
  dispatch: Dispatch,
  type: IrType,
  loc: SrcLoc,
  arm: (info: ClassInfo) => IrExpr,
): IrExpr {
  const { classes, self } = dispatch;
  let result = arm(classes[classes.length - 1]!);
  for (let i = classes.length - 2; i >= 0; i--) {
    const c = classes[i]!;
    result = {
      kind: "ternary",
      cond: { kind: "instanceOf", value: self!, className: c.def.name, type: BOOL, loc },
      then: arm(c),
      else_: result,
      type,
      loc,
    };
  }
  return result;
}

/** Whether returning the function from its enclosing function counts as an
 * escape for the new.target scan. Coordinator decision d-1b8b15: a return
 * into the program's own statically typed native code is a native use, not an
 * escape (the gateway shape returns its provider function); exports and the
 * other escapes still refuse. */
const RETURN_COUNTS_AS_ESCAPE = false;

/** The function-like node whose `new.target` this is (the nearest
 * non-arrow function or the module). */
function enclosingPlainFunction(node: ts.Node): ts.FunctionLikeDeclaration | null {
  for (let p = node.parent; p !== undefined; p = p.parent) {
    if (ts.isArrowFunction(p)) continue;
    if (ts.isConstructorDeclaration(p)) return null;
    if (ts.isFunctionLike(p) && !ts.isArrowFunction(p)) return p as ts.FunctionLikeDeclaration;
    if (ts.isSourceFile(p)) return null;
  }
  return null;
}

/** The symbols that name `fn` from outside: its declaration name, a named
 * function expression's own name, and the variable binding it initializes. */
function functionNameSymbols(lowerer: Lowerer, fn: ts.FunctionLikeDeclaration): ts.Symbol[] {
  const symbols: ts.Symbol[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (node === undefined) return;
    const symbol = lowerer.checker.getSymbolAtLocation(node);
    if (symbol !== undefined && !symbols.includes(symbol)) symbols.push(symbol);
  };
  if (fn.name !== undefined && ts.isIdentifier(fn.name)) add(fn.name);
  const parent = fn.parent;
  if (parent !== undefined && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
    add(parent.name);
  return symbols;
}

/** Whether every use of `fn` in the program keeps it a local, directly called
 * value: a call callee, a member access base, a typeof operand, or its own
 * declaration. Returns the refusing reason for anything else. */
function escapeOfFunction(
  lowerer: Lowerer,
  fn: ts.FunctionLikeDeclaration,
  symbols: readonly ts.Symbol[],
): string | null {
  const wanted = new Set(symbols);
  for (const sf of lowerer.moduleOrder) {
    let reason: string | null = null;
    ts.walkPreorder(sf, (node) => {
      if (reason !== null || !ts.isIdentifier(node)) return;
      const symbol = lowerer.resolveValueSymbol(node);
      if (symbol === null || !wanted.has(symbol)) return;
      const parent = node.parent;
      if (parent === undefined) return;
      // The `target` name of a `new.target` meta-property is not a reference.
      if (ts.isMetaProperty(parent)) return;
      // The declaration itself, or the initializer that names the function.
      if (ts.isFunctionDeclaration(parent) && parent.name === node) return;
      if (ts.isVariableDeclaration(parent) && parent.name === node) return;
      if (ts.isFunctionExpression(parent) && parent.name === node) return;
      if (ts.isTypeOfExpression(parent)) return;
      if (ts.isCallExpression(parent) && parent.expression === node) return;
      // `f.x`, `f.x = v`: members on the function value, not the value itself.
      // `.prototype` is the exception: its `constructor` is the function
      // again, so `f.prototype.constructor` could be constructed with new.
      // `.bind` is the other: a bound copy is constructible as `new (f.bind(x))()`.
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        if (parent.name.text === "prototype") reason = "its prototype exposes its constructor";
        else if (parent.name.text === "bind") reason = "a bound copy of it is constructible";
        return;
      }
      if (ts.isNewExpression(parent) && parent.expression === node) {
        reason = "a 'new' site names it";
        return;
      }
      if (ts.isExportSpecifier(parent)) {
        reason = "it is exported";
        return;
      }
      if (ts.isReturnStatement(parent)) {
        if (RETURN_COUNTS_AS_ESCAPE) {
          reason = "it is returned from its enclosing function";
          return;
        }
        // Returning the function hands it to the enclosing function's
        // callers, so their uses of the call's result decide: a caller that
        // only calls it keeps the fold, and one that can construct it
        // refuses.
        const owner = enclosingPlainFunction(parent);
        const escaped =
          owner === null
            ? "it is returned from the module's top level"
            : returnedValueEscapes(lowerer, owner);
        if (escaped !== null) reason = escaped;
        return;
      }
      if (
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        reason = "it is assigned to another value";
        return;
      }
      reason = `it is handed on ('${parent.getText().slice(0, 40)}')`;
    });
    if (reason !== null) return reason;
  }
  return null;
}

/** Whether the function whose `new.target` this scan is deciding escapes when
 * `owner` returns it. Returning it hands it to every caller of `owner`, so the
 * callers' uses of the result are followed: a result that is only called (or
 * read as a member, or stored once and then used so) cannot be constructed,
 * while a result handed on, cast, stored in a container, returned again, or
 * named by a `new` site can be. Stored copies count under every name they are
 * bound to, and `owner.call(...)`/`owner.apply(...)` answer the same result.
 * Anything the scan cannot follow answers a reason, which keeps the named
 * refusal. */
function returnedValueEscapes(lowerer: Lowerer, owner: ts.FunctionLikeDeclaration): string | null {
  const ownerSymbols = functionNameSymbols(lowerer, owner);
  if (ownerSymbols.length === 0) return "its enclosing function has no name to follow";
  /** A call's result is the returned function itself; a stored copy is that
   * value under another name, so its own uses are the same question. */
  const queue: { symbols: readonly ts.Symbol[]; callResult: boolean }[] = [
    { symbols: ownerSymbols, callResult: false },
  ];
  const seen = new Set<ts.Symbol>();
  let reason: string | null = null;
  /** Follow what the caller does with `invocation`'s value, which is the
   * returned function: `owner(...)`, `owner.call(...)` and `owner.apply(...)`
   * all answer it. */
  const followResult = (invocation: ts.Expression): void => {
    const use = invocation.parent;
    if (use === undefined) return;
    if (ts.isCallExpression(use) && use.expression === invocation) return;
    if (ts.isTypeOfExpression(use)) return;
    if (ts.isPropertyAccessExpression(use) && use.expression === invocation) {
      if (use.name.text === "prototype")
        reason = "a caller reads the returned function's prototype";
      return;
    }
    if (
      ts.isVariableDeclaration(use) &&
      use.initializer === invocation &&
      ts.isIdentifier(use.name)
    ) {
      const stored = lowerer.checker.getSymbolAtLocation(use.name);
      if (stored !== undefined) queue.push({ symbols: [stored], callResult: true });
      return;
    }
    if (ts.isReturnStatement(use)) {
      const next = enclosingPlainFunction(use);
      const nextSymbols = next === null ? [] : functionNameSymbols(lowerer, next);
      if (nextSymbols.length === 0) {
        reason = "a caller returns the result again to code this scan cannot follow";
        return;
      }
      queue.push({ symbols: nextSymbols, callResult: false });
      return;
    }
    reason = `a caller uses the returned function ('${use.getText().slice(0, 40)}')`;
  };
  /** The call whose callee is `callee`, through parentheses. */
  const callOfCallee = (callee: ts.Expression): ts.CallExpression | undefined => {
    let outer = callee;
    while (outer.parent !== undefined && ts.isParenthesizedExpression(outer.parent))
      outer = outer.parent;
    const parent = outer.parent;
    return parent !== undefined && ts.isCallExpression(parent) && parent.expression === outer
      ? parent
      : undefined;
  };
  while (queue.length > 0 && reason === null) {
    const { symbols, callResult } = queue.shift()!;
    const fresh = symbols.filter((symbol) => {
      if (seen.has(symbol)) return false;
      seen.add(symbol);
      return true;
    });
    if (fresh.length === 0) continue;
    const wanted = new Set(fresh);
    for (const sf of lowerer.moduleOrder) {
      if (reason !== null) break;
      ts.walkPreorder(sf, (node) => {
        if (reason !== null || !ts.isIdentifier(node)) return;
        const symbol = lowerer.resolveValueSymbol(node);
        if (symbol === null || !wanted.has(symbol)) return;
        const parent = node.parent;
        if (parent === undefined) return;
        if (ts.isFunctionDeclaration(parent) && parent.name === node) return;
        if (ts.isVariableDeclaration(parent) && parent.name === node) return;
        if (ts.isFunctionExpression(parent) && parent.name === node) return;
        if (ts.isTypeOfExpression(parent)) return;
        if (ts.isNewExpression(parent) && parent.expression === node) {
          reason = "a caller constructs the returned function";
          return;
        }
        if (ts.isCallExpression(parent) && parent.expression === node) {
          // `owner(...)` answers the returned function: what the caller does
          // with it is the next question. Calling the returned function
          // itself is not.
          if (!callResult) followResult(parent);
          return;
        }
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (parent.name.text === "prototype") {
            reason = "a caller reads the returned function's prototype";
            return;
          }
          // A bound copy is callable and constructible: `new (f.bind(x))()`
          // builds a new value from the same function.
          if (parent.name.text === "bind") {
            reason = "a caller binds the returned function into a value it can construct";
            return;
          }
          // `owner.call(...)` and `owner.apply(...)` reach the factory without
          // naming it as the callee, and their value is the returned function
          // too. Reading those members without calling them is harmless.
          if (!callResult && (parent.name.text === "call" || parent.name.text === "apply")) {
            const invocation = callOfCallee(parent);
            if (invocation !== undefined) followResult(invocation);
            return;
          }
          return;
        }
        if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
          // `const alias = value` is the same value under another name, so
          // the alias's uses are the same question.
          const alias = ts.isIdentifier(parent.name)
            ? lowerer.checker.getSymbolAtLocation(parent.name)
            : undefined;
          if (alias === undefined) {
            reason = `a caller hands the returned function on ('${parent.getText().slice(0, 40)}')`;
            return;
          }
          queue.push({ symbols: [alias], callResult });
          return;
        }
        reason = `a caller hands the returned function on ('${parent.getText().slice(0, 40)}')`;
      });
    }
  }
  return reason;
}

/** Whether the plain function whose body contains `expr` provably cannot be
 * constructed or reached by an unknown caller: no `new` site names it, it is
 * not exported, not stored or handed on, and it does not escape. */
function plainFunctionNeverConstructed(lowerer: Lowerer, expr: ts.MetaProperty): boolean {
  const fn = enclosingPlainFunction(expr);
  if (fn === null) return false;
  // Only a function declaration, or a function expression that IS the
  // initializer of a named variable, is followed through its binding. An
  // expression stored in a property, an argument, an array or a return value
  // is reachable through that container, which the scan cannot follow: such a
  // value could be constructed by whoever holds the container.
  if (!ts.isFunctionDeclaration(fn)) {
    const parent = fn.parent;
    if (parent === undefined || !ts.isVariableDeclaration(parent) || parent.initializer !== fn)
      return false;
  }
  // `export function f`, `export default function f`: an export by modifier.
  const exported = (node: ts.Node | undefined): boolean => {
    const modifiers = (
      node as (ts.Node & { modifiers?: { nodes?: readonly ts.Node[] } }) | undefined
    )?.modifiers?.nodes;
    return modifiers !== undefined && modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  };
  if (exported(fn)) return false;
  if (fn.parent !== undefined && ts.isVariableDeclarationList(fn.parent)) {
    if (exported(fn.parent.parent)) return false;
  }
  const symbols = functionNameSymbols(lowerer, fn);
  if (symbols.length === 0) return false;
  return escapeOfFunction(lowerer, fn, symbols) === null;
}

function refuseFunction(lowerer: Lowerer, expr: ts.MetaProperty): never {
  return lowerer.unsupported(
    "SC1090",
    expr,
    "'new.target' in a plain function (a constructible function's invocation record does not exist in compiled code; use a class constructor)",
  );
}

/** `new.target` as a value. */
export function lowerNewTarget(lowerer: Lowerer, expr: ts.MetaProperty): IrExpr {
  const loc = locOf(expr);
  if (bindingOf(expr).kind === "function") {
    // A method body's `new.target` (TS17013, JS_OPINIONS): legal JavaScript
    // and always undefined, because a method is not constructable. Reached
    // only through the admitted site, so a function body that refused before
    // keeps its refusal. The checker types the meta-property `any` there, and
    // the value is the dynamic undefined Node reads.
    if (lowerer.opinionAt(expr, 17013)) return dynUndefinedExpr(loc);
    // A plain function the program never constructs and never hands to an
    // unknown caller: Node reads `new.target` as undefined inside every call
    // such a program can make.
    if (plainFunctionNeverConstructed(lowerer, expr)) return dynUndefinedExpr(loc);
    refuseFunction(lowerer, expr);
  }
  const dispatch = dispatchOf(lowerer, expr)!;
  const type: IrType = { kind: "classval", className: dispatch.info.def.name };
  for (const c of dispatch.classes) {
    if (c.generic) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `'new.target' as a value where '${c.def.jsName ?? c.def.name}' is a generic subclass (its instantiations have no common class value; read 'new.target.name' or compare 'new.target' with a class instead)`,
      );
    }
    if (c !== dispatch.info && !lowerer.ctorAbiEquals(c, dispatch.info)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        `'new.target' as a value where '${c.def.jsName ?? c.def.name}' constructs with a different signature than '${dispatch.info.def.jsName ?? dispatch.info.def.name}' (read 'new.target.name' or compare 'new.target' with a class instead)`,
      );
    }
  }
  return select(dispatch, type, loc, (c) =>
    lowerer.coerceToExpected(classValueRef(lowerer, c, expr), type),
  );
}

/** `new.target.name`: the exact class's name, without materializing a
 * class value (subclasses may construct with other signatures). */
export function lowerNewTargetName(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || access.name.text !== "name") return null;
  let target: ts.Expression = access.expression;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (!isNewTarget(target) || bindingOf(target).kind !== "constructor") return null;
  const dispatch = dispatchOf(lowerer, target);
  if (!dispatch) return null;
  const loc = locOf(access);
  return select(dispatch, STRING, loc, (c) => {
    // An own static `name` field replaces the class's name; a subclass has
    // its own name. An instantiation's statics are its family's.
    const owner = c.genericInstance?.family ?? c;
    const field = owner.staticFields.find((f) => f.name === "name");
    if (field !== undefined) {
      if (field.type.kind !== "string")
        lowerer.unsupported(
          "SC1090",
          access,
          `'new.target.name' where '${c.def.jsName ?? c.def.name}' declares a static 'name' that is not a string`,
        );
      return { kind: "varRef", localId: field.globalId, type: field.type, loc };
    }
    if (owner.staticMethods?.has("name") || owner.genericStatics?.has("name"))
      lowerer.unsupported(
        "SC1090",
        access,
        `'new.target.name' where '${c.def.jsName ?? c.def.name}' declares a static method 'name'`,
      );
    // A generic family's instantiations share its name.
    if (c.generic)
      return { kind: "strLit", value: c.def.jsName ?? c.generic.baseName, type: STRING, loc };
    return {
      kind: "libCall",
      fn: "class.name",
      args: [classValueRef(lowerer, c, target)],
      type: STRING,
      loc,
    };
  });
}

/** `new.target === C` (and `!==`, `==`, `!=`, either operand order) with a
 * program class named by the other operand: an exact-class test. */
export function lowerNewTargetComparison(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrExpr | null {
  const op = expr.operatorToken.kind;
  const negated =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  if (
    !negated &&
    op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    op !== ts.SyntaxKind.EqualsEqualsToken
  )
    return null;
  const left = withoutParentheses(expr.left);
  const right = withoutParentheses(expr.right);
  const target = isNewTarget(left) ? left : isNewTarget(right) ? right : null;
  if (!target || bindingOf(target).kind !== "constructor") return null;
  const other = target === left ? right : left;
  if (!ts.isIdentifier(other)) return null;
  // A constructor's new.target is never undefined.
  if (other.text === "undefined" && (lowerer.typeOf(other).flags & ts.TypeFlags.Undefined) !== 0)
    return { kind: "boolLit", value: negated, type: BOOL, loc: locOf(expr) };
  const symbol = lowerer.resolveValueSymbol(other);
  const named = symbol ? lowerer.classBySymbol.get(symbol) : undefined;
  if (!named || named.generic || named.localClass) return null;
  const dispatch = dispatchOf(lowerer, target);
  if (!dispatch) return null;
  const loc = locOf(expr);
  return select(dispatch, BOOL, loc, (c) => ({
    kind: "boolLit",
    value: (c === named) !== negated,
    type: BOOL,
    loc,
  }));
}
