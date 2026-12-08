import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { typeEquals, type IrType } from "../../ir/ir.js";
import { isJsSourceFile } from "../program.js";
import { isThisParameter } from "./call-signatures.js";
import { hasExplicitJsDocReturn } from "./function-returns.js";
import { hasJsTypeAnnotation } from "./lower-stmts.js";
import { isCheckerPanic } from "../../diagnostics/diagnostic.js";

/** Whether a checked-dynamic argument leaves a JS call's overload
 * undecided.
 *
 * The checker resolves an overloaded call whose argument is `any` (an
 * untyped parameter, a value read from one) to the FIRST overload that
 * argument satisfies, but the value can match any overload at run time:
 * `generateKeyPairSync("ec", options)` answers KeyObjects or encoded
 * strings by the options' contents, `digest(encoding)` a Buffer when the
 * encoding is undefined. When another overload the call could take at
 * run time returns a different type, the resolved overload's return is a
 * guess, and the result is checked-dynamic instead.
 *
 * An overload is reachable when the arguments fit its arity (trailing
 * checked-dynamic or `undefined` arguments may be absent) and every
 * statically typed argument is assignable to its parameter. Generic
 * overloads whose return cannot be mapped without instantiation do not
 * count, so the resolved instantiation stands for them. */
export function dynamicOverloadChoice(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.NewExpression,
): boolean {
  return cachedAnswer(lowerer, expr, () => computeDynamicOverloadChoice(lowerer, expr));
}

/** Whether a value's checker type rests on an undecided overload: a call
 * whose argument is checked-dynamic (dynamicOverloadChoice), a call whose
 * implementation returns a checked-dynamic value under static overload
 * returns (overloadImplementationReturnsDynamic), a call to a function
 * returning one of these, a branch or logical selection between them, a
 * member read off one, or a read of an unannotated binding initialized
 * with one (destructured or not). Such a value is checked-dynamic wherever
 * the checker's inference would otherwise carry the guess into a member, a
 * binding or a return. */
export function guessedOverloadValue(lowerer: Lowerer, expr: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(expr) || ts.isAwaitExpression(expr)) expr = expr.expression;
  // An arm that may be a guessed overload value makes the whole choice one:
  // `cond ? create(tag) : textNode` holds whichever arm ran, and the
  // checker's union types that arm from the resolved overload's guess.
  if (ts.isConditionalExpression(expr))
    return (
      guessedOverloadValue(lowerer, expr.whenTrue) || guessedOverloadValue(lowerer, expr.whenFalse)
    );
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (
      op === ts.SyntaxKind.AmpersandAmpersandToken ||
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken
    )
      return guessedOverloadValue(lowerer, expr.left) || guessedOverloadValue(lowerer, expr.right);
    if (op === ts.SyntaxKind.CommaToken) return guessedOverloadValue(lowerer, expr.right);
  }
  if (ts.isCallExpression(expr) || ts.isNewExpression(expr)) {
    if (overloadImplementationReturnsDynamic(lowerer, expr)) return true;
    const decl = lowerer.checker.getResolvedSignature(expr)?.declaration;
    if (
      decl !== undefined &&
      (ts.isFunctionDeclaration(decl) ||
        ts.isFunctionExpression(decl) ||
        ts.isArrowFunction(decl) ||
        ts.isMethodDeclaration(decl)) &&
      returnsGuessedOverloadValue(lowerer, decl)
    )
      return true;
    if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return false;
    return dynamicOverloadChoice(lowerer, expr);
  }
  // A member read off such a value: the member's type is the resolved
  // overload's guess too (`generateKeyPairSync("rsa-pss", options)`
  // resolves to the PEM overload, so `.publicKey` is its `string` although
  // the call may answer the KeyObject pair).
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr))
    return guessedOverloadValue(lowerer, expr.expression);
  return ts.isIdentifier(expr) && guessedOverloadIdentifier(lowerer, expr);
}

/** Whether a call's resolved signature is a guess because the implementation
 * its overloads share returns a checked-dynamic value.
 *
 * TypeScript resolves an overload by the signatures alone, but the runtime
 * answers through the one implementation body, so a resolved return the
 * implementation does not promise (`any` in a declaration's
 * `createElement(tag: string): any` implementation over class-returning
 * overloads) is a type-world claim the value need not match. Such a call's
 * result is checked-dynamic wherever the checker's inferred type would
 * otherwise carry the guess into a binding, member read or return. */
export function overloadImplementationReturnsDynamic(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.NewExpression,
): boolean {
  const callee = expr.expression;
  const checker = lowerer.checker;
  let symbol: ts.Symbol | undefined;
  if (ts.isPropertyAccessExpression(callee) || ts.isIdentifier(callee))
    symbol = checker.getSymbolAtLocation(
      ts.isPropertyAccessExpression(callee) ? callee.name : callee,
    );
  else return false;
  if (symbol === undefined) return false;
  const calleeType = checker.getTypeAtLocation(callee);
  const signatures = ts.isNewExpression(expr)
    ? checker.getConstructSignatures(calleeType)
    : checker.getCallSignatures(calleeType);
  if (signatures.length < 2) return false;
  const resolved = checker.getResolvedSignature(expr);
  if (!resolved) return false;
  const resolvedReturn = lowerer.mapTypeOf(checker.getReturnTypeOfSignature(resolved));
  if (!resolvedReturn || resolvedReturn.kind === "dyn" || resolvedReturn.kind === "void")
    return false;
  for (const decl of symbol.declarations ?? []) {
    if (!ts.isFunctionDeclaration(decl) && !ts.isMethodDeclaration(decl)) continue;
    if (!decl.body) continue;
    const signature = checker.getSignatureFromDeclaration(decl);
    if (!signature) continue;
    const returned = checker.getReturnTypeOfSignature(signature);
    // Only a checked-dynamic implementation result is a guess under a
    // static overload return. `any`/`unknown` have no mapping of their own
    // but are exactly the checked-dynamic result; an unmappable generic
    // (`T[]` before instantiation) says nothing about the call's result.
    if (lowerer.mapTypeOf(returned)?.kind === "dyn") return true;
    if ((returned.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  }
  return false;
}

/** Whether an identifier, as a binding's declared name or as a read,
 * names a guessedOverloadBinding. */
export function guessedOverloadIdentifier(lowerer: Lowerer, node: ts.Identifier): boolean {
  return cachedAnswer(lowerer, node, () => {
    const parent = node.parent;
    if (
      parent !== undefined &&
      (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent)) &&
      parent.name === node
    )
      return guessedOverloadBinding(lowerer, parent);
    const decl = lowerer.checker.getSymbolAtLocation(node)?.valueDeclaration;
    return decl !== undefined && guessedOverloadBinding(lowerer, decl);
  });
}

/** Whether `decl` is an unannotated variable or destructured binding whose
 * declaration's initializer is a guessedOverloadValue. */
function guessedOverloadBinding(lowerer: Lowerer, decl: ts.Node): boolean {
  let root: ts.Node | undefined = decl;
  while (root && ts.isBindingElement(root) && root.parent && ts.isBindingPattern(root.parent)) {
    root = root.parent.parent;
  }
  if (!root) return false;
  if (!ts.isVariableDeclaration(root) || !root.initializer || root.type) return false;
  // A JavaScript declaration's JSDoc annotation is a declared type like
  // `root.type`; a TypeScript declaration with either keeps its checks.
  if (isJsSourceFile(ts.getSourceFileOfNode(root)) && hasJsTypeAnnotation(root)) return false;
  const init = root.initializer;
  return cachedAnswer(lowerer, root, () => guessedOverloadValue(lowerer, init));
}

/** Whether a return of the unannotated JS function `decl` itself is a
 * guessedOverloadValue. */
export function returnsGuessedOverloadValue(
  lowerer: Lowerer,
  decl: ts.SignatureDeclaration,
): boolean {
  if (decl.type || decl.asteriskToken || hasExplicitJsDocReturn(decl)) return false;
  return cachedAnswer(lowerer, decl, () => {
    if (ts.isArrowFunction(decl) && decl.body && !ts.isBlock(decl.body)) {
      return guessedOverloadValue(lowerer, decl.body);
    }
    let found = false;
    const scan = (node: ts.Node): void => {
      if (found || (node !== decl && ts.isFunctionLike(node))) return;
      if (ts.isReturnStatement(node) && node.expression) {
        found = guessedOverloadValue(lowerer, node.expression);
      }
      ts.forEachChild(node, scan);
    };
    scan(decl);
    return found;
  });
}

/** One answer per node; a node asked again while its answer is being
 * computed (recursive functions, self-referencing bindings) answers
 * false. */
function cachedAnswer(lowerer: Lowerer, node: ts.Node, compute: () => boolean): boolean {
  const cached = lowerer.dynamicOverloadAnswers.get(node);
  if (cached !== undefined) return cached;
  lowerer.dynamicOverloadAnswers.set(node, false);
  const answer = compute();
  lowerer.dynamicOverloadAnswers.set(node, answer);
  return answer;
}

function computeDynamicOverloadChoice(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.NewExpression,
): boolean {
  // TypeScript sources keep the resolved overload: their reads validate
  // the value against it where it is used.
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return false;
  const args = expr.arguments?.nodes ?? [];
  if (args.length === 0 || args.some(ts.isSpreadElement)) return false;
  const dynamic = args.map((arg) => checkedDynamicArgument(lowerer, arg));
  if (!dynamic.includes(true)) return false;
  const checker = lowerer.checker;
  const calleeType = checker.getTypeAtLocation(expr.expression);
  const signatures = ts.isNewExpression(expr)
    ? checker.getConstructSignatures(calleeType)
    : checker.getCallSignatures(calleeType);
  if (signatures.length < 2) return false;
  const resolved = checker.getResolvedSignature(expr);
  if (!resolved) return false;
  const resolvedReturn = lowerer.mapTypeOf(checker.getReturnTypeOfSignature(resolved));
  if (resolvedReturn === null) return false;
  // Arguments that may be absent at run time: the trailing run of
  // checked-dynamic and `undefined` arguments.
  let present = args.length;
  while (present > 0 && (dynamic[present - 1] || isUndefinedArgument(args[present - 1]!))) {
    present--;
  }
  for (const signature of signatures) {
    const decl = signature.declaration;
    if (!decl || decl === resolved.declaration || !ts.isFunctionLike(decl)) continue;
    const generic = signature.getTypeParameters().length > 0;
    const params = decl.parameters.nodes.filter((param) => !isThisParameter(param));
    const required = params.filter(
      (param) => !param.questionToken && !param.initializer && !param.dotDotDotToken,
    ).length;
    const maximum = params.some((param) => param.dotDotDotToken) ? Infinity : params.length;
    if (required > args.length || present > maximum) continue;
    const symbols = signature.getParameters();
    let fits = true;
    for (let i = 0; i < args.length && i < params.length && fits; i++) {
      if (dynamic[i] || generic || params[i]!.dotDotDotToken) continue;
      const symbol = symbols[i];
      if (!symbol) continue;
      fits = checker.isTypeAssignableTo(
        checker.getTypeAtLocation(args[i]!),
        checker.getTypeOfSymbol(symbol),
      );
    }
    if (!fits) continue;
    const candidate = lowerer.mapTypeOf(checker.getReturnTypeOfSignature(signature));
    if (candidate !== null && !holdsResult(resolvedReturn, candidate)) return true;
  }
  return false;
}

/** Whether a value of the resolved overload's mapped return also holds
 * every value of `candidate`: the same type, or a checked-dynamic one (a
 * promise of one fulfills with anything). */
function holdsResult(resolved: IrType, candidate: IrType): boolean {
  if (resolved.kind === "dyn" || typeEquals(resolved, candidate)) return true;
  return (
    resolved.kind === "promise" &&
    candidate.kind === "promise" &&
    holdsResult(resolved.inner, candidate.inner)
  );
}

function checkedDynamicArgument(lowerer: Lowerer, arg: ts.Expression): boolean {
  // The checker panics on some arguments here (an empty array argument of a
  // JavaScript `apply` call reaches an upstream TupleType cast); the query is
  // an overload refinement, so a panic leaves the documented answer.
  let any = false;
  try {
    any = (lowerer.checker.getTypeAtLocation(arg).flags & ts.TypeFlags.Any) !== 0;
  } catch (error) {
    if (!isCheckerPanic(error)) throw error;
  }
  if (any) return true;
  try {
    return (lowerer.typeOf(arg).flags & ts.TypeFlags.Any) !== 0;
  } catch (error) {
    if (!isCheckerPanic(error)) throw error;
    return false;
  }
}

function isUndefinedArgument(arg: ts.Expression): boolean {
  return (ts.isIdentifier(arg) && arg.text === "undefined") || ts.isVoidExpression(arg);
}
