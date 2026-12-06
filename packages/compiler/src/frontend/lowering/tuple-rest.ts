import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";

/** The element position where a tuple's rest element starts, or null when
 * the type is not a tuple (or an alias of one) with a rest element. */
export function tupleRestStartInType(
  checker: ts.TypeChecker,
  node: ts.TypeNode | undefined,
  seen: Set<ts.Node> = new Set(),
): number | null {
  let typeNode = node;
  while (
    typeNode !== undefined &&
    (ts.isParenthesizedTypeNode(typeNode) ||
      (ts.isTypeOperatorNode(typeNode) && typeNode.operator === ts.SyntaxKind.ReadonlyKeyword))
  )
    typeNode = typeNode.type;
  if (typeNode === undefined || seen.has(typeNode)) return null;
  seen.add(typeNode);
  if (ts.isTupleTypeNode(typeNode)) {
    const elements = typeNode.elements.nodes;
    for (let index = 0; index < elements.length; index++) {
      const element = elements[index]!;
      if (ts.isRestTypeNode(element) || (ts.isNamedTupleMember(element) && element.dotDotDotToken))
        return index;
    }
    return null;
  }
  if (!ts.isTypeReferenceNode(typeNode)) return null;
  const symbol = checker.getSymbolAtLocation(typeNode.typeName);
  const target =
    symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const alias = target?.declarations?.find((decl) => ts.isTypeAliasDeclaration(decl));
  // A generic alias (`type R<T> = [...T[]]`) keeps the same element layout
  // for every instantiation: the rest position is the alias body's.
  return alias === undefined ? null : tupleRestStartInType(checker, alias.type, seen);
}

/** The rest start of the tuple annotation on the binding `receiver` names. */
export function declaredTupleRestStart(lowerer: Lowerer, receiver: ts.Expression): number | null {
  let e = receiver;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isIdentifier(e)) return null;
  const decl = lowerer.checker.getSymbolAtLocation(e)?.valueDeclaration;
  if (decl === undefined || (!ts.isVariableDeclaration(decl) && !ts.isParameter(decl))) return null;
  return tupleRestStartInType(lowerer.checker, decl.type);
}
