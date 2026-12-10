import * as ts from "../ts7/adapter.js";
import { isDynTypedRefType, type IrLocal, type IrType } from "../../ir/ir.js";
import type { Lowerer } from "./lowerer.js";

/** `const x = dynValue as RecordT` whose every reference READS a declared
 * member of T. TypeScript erases the assertion, so Node keeps the dynamic
 * value and each read answers the member's actual value: a member whose
 * value does not fit T is still read as it is. The binding holds the dynamic
 * value, and only this shape takes that path — a binding used as a value
 * (spread, delete, a write, an argument of the whole record, a closure
 * capture) keeps the checked conversion, so no other program changes.
 *
 * The static-only tier (`--strict`) keeps the checked conversion as well:
 * there the claim is checked when the cast runs. */
export function lenientDynCastBinding(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (lowerer.tierMode !== "auto") return false;
  const cached = lenientCache.get(decl);
  if (cached !== undefined && cached.tier === lowerer.tierMode) return cached.value;
  if (!ts.isIdentifier(decl.name) || decl.type !== undefined || decl.initializer === undefined)
    return false;
  const cast = assertionInitializerOf(decl);
  if (cast === null) return false;
  let operand: IrType | null = null;
  try {
    operand = lowerer.mapTypeOf(lowerer.typeOf(cast.expression));
  } catch {
    return false;
  }
  if (operand?.kind !== "dyn") return false;
  const target = lowerer.mapAssertionTargetType(lowerer.checker.getTypeFromTypeNode(cast.type));
  if (target?.kind !== "record") return false;
  const shape = lowerer.shapes.get(target.shapeId);
  if (shape === undefined || shape.indexValue !== undefined) return false;
  const fields = new Set(shape.fields.map((field) => field.name));
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (!symbol) return false;
  // An exported binding can be read from another file, where the leniency
  // is not visible: leave it to the checked conversion.
  if (exportsBinding(decl, symbol)) return false;
  const sf = ts.getSourceFileOfNode(decl);
  const scope = enclosingFunctionLike(decl);
  let uses = 0;
  let safe = true;
  ts.walkPreorder(sf, (node) => {
    if (!safe) return "stop";
    if (!ts.isIdentifier(node) || node.text !== decl.name.text) return undefined;
    if (node === decl.name) return undefined;
    let found: ts.Symbol | undefined;
    try {
      found = lowerer.checker.getSymbolAtLocation(node);
    } catch {
      safe = false;
      return "stop";
    }
    if (found !== symbol) return undefined;
    // A captured binding reads through the closure's own local; the
    // interception below names the declaring scope's storage.
    if (enclosingFunctionLike(node) !== scope) {
      safe = false;
      return "stop";
    }
    const access = node.parent;
    if (
      access === undefined ||
      !(
        (ts.isPropertyAccessExpression(access) && access.expression === node) ||
        (ts.isElementAccessExpression(access) && access.expression === node)
      ) ||
      memberName(access) === null ||
      !fields.has(memberName(access)!) ||
      access.questionDotToken !== undefined ||
      !isDynamicReadUse(lowerer, access)
    ) {
      safe = false;
      return "stop";
    }
    uses++;
    return undefined;
  });
  const value = safe && uses > 0;
  lenientCache.set(decl, { tier: lowerer.tierMode, value });
  return value;
}

/** The storage a member read consults: the dynamic value the cast kept,
 * the typed record the fit probe built, and whether the value fit. */
export interface LenientCastStorage {
  readonly source: IrLocal;
  /** The typed record and its fit flag, present only when the cast's operand
   * is fresh (nothing else can reach it), so a snapshot of it cannot go
   * stale; reads of a shared operand stay on the dynamic value. */
  readonly record: IrLocal | null;
  readonly fits: IrLocal | null;
}

/** Storage by declaration, written by the declaration's lowering and read
 * by the member reads of the same unit (the gate keeps every use in the
 * declaring scope). */
const storageByDecl = new WeakMap<ts.VariableDeclaration, LenientCastStorage>();

export function recordLenientCastStorage(
  decl: ts.VariableDeclaration,
  storage: LenientCastStorage,
): void {
  storageByDecl.set(decl, storage);
}

/** The storage of the binding `expression` names, or null for any other
 * expression. */
export function lenientCastStorageOf(
  lowerer: Lowerer,
  expression: ts.Expression,
): LenientCastStorage | null {
  let e: ts.Expression = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isIdentifier(e)) return null;
  let symbol: ts.Symbol | undefined;
  try {
    symbol = lowerer.checker.getSymbolAtLocation(e);
  } catch {
    return null;
  }
  for (const decl of symbol?.declarations ?? []) {
    if (!ts.isVariableDeclaration(decl)) continue;
    const storage = storageByDecl.get(decl);
    if (storage !== undefined) return storage;
  }
  return null;
}

/** The record type a lenient binding's cast claims, for the typed read. */
export function lenientCastTarget(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): (IrType & { kind: "record" }) | null {
  const cast = assertionInitializerOf(decl);
  if (cast === null) return null;
  let target: IrType | null = null;
  try {
    target = lowerer.mapAssertionTargetType(lowerer.checker.getTypeFromTypeNode(cast.type));
  } catch {
    return null;
  }
  return target?.kind === "record" ? target : null;
}

/** Whether a `dynFrom` of this type takes a live reference rather than a
 * snapshot: a record, an array, bytes, or a typed-ref kind. A string or a
 * union (a string arm, for one) boxes as a snapshot, and asking for a live
 * box of it is a compiler error. */
export function boxesLive(type: IrType): boolean {
  return (
    type.kind === "record" ||
    type.kind === "array" ||
    type.kind === "bytes" ||
    isDynTypedRefType(type)
  );
}

/** Per-declaration memo of the gate's answer: a member read asks it for
 * every access, and the gate walks the source file. */
const lenientCache = new WeakMap<ts.VariableDeclaration, { tier: string; value: boolean }>();

/** Whether `expression` names a binding a cast-erased dynamic value
 * initialized ([lenientDynCastBinding]): a member read through it answers
 * the member the value actually stores. */
export function erasedCastBindingReceiver(lowerer: Lowerer, expression: ts.Expression): boolean {
  let e: ts.Expression = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isIdentifier(e)) return false;
  let symbol: ts.Symbol | undefined;
  try {
    symbol = lowerer.checker.getSymbolAtLocation(e);
  } catch {
    return false;
  }
  return (
    symbol?.declarations.some(
      (decl) => ts.isVariableDeclaration(decl) && lenientDynCastBinding(lowerer, decl),
    ) ?? false
  );
}

/** The assertion an initializer spells, through parentheses: only the
 * erased `as`/`<T>` forms. */
export function assertionInitializerOf(
  decl: ts.VariableDeclaration,
): (ts.AsExpression | ts.TypeAssertion) | null {
  let init = decl.initializer;
  while (init !== undefined && ts.isParenthesizedExpression(init)) init = init.expression;
  if (init === undefined) return null;
  return ts.isAsExpression(init) || ts.isTypeAssertion(init) ? init : null;
}

/** The literal member name an access reads, or null for a computed key. */
function memberName(
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): string | null {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  let key: ts.Expression = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) return key.text;
  if (ts.isNumericLiteral(key)) return String(Number(key.text));
  return null;
}

/** Whether the read feeds a consumer that takes the value dynamically, so
 * the member's actual value survives as Node's does: a `console` call's
 * argument, `JSON.stringify`'s argument, a template substitution, or the
 * return of a function declared to answer a dynamic type. Every other
 * consumer still expects the declared member type, and those reads keep the
 * checked conversion (the binding is not erased). */
function isDynamicReadUse(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): boolean {
  const parent = access.parent;
  if (parent === undefined) return false;
  if (ts.isTemplateSpan(parent)) return true;
  if (ts.isReturnStatement(parent)) {
    const fn = enclosingFunctionLike(access);
    const annotation = fn === undefined ? undefined : fnTypeNode(fn);
    if (annotation === undefined) return false;
    let declared: IrType | null = null;
    try {
      declared = lowerer.mapTypeOf(lowerer.checker.getTypeFromTypeNode(annotation));
    } catch {
      return false;
    }
    return declared?.kind === "dyn" || declared?.kind === "void";
  }
  if (!ts.isCallExpression(parent)) return false;
  if (!parent.arguments.nodes.includes(access as ts.Expression)) return false;
  const callee = parent.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const receiver = callee.expression;
  if (!ts.isIdentifier(receiver)) return false;
  if (receiver.text === "console")
    return ["log", "error", "warn", "info", "debug", "dir"].includes(callee.name.text);
  if (receiver.text === "JSON" && callee.name.text === "stringify")
    return parent.arguments.nodes[0] === (access as ts.Expression);
  return false;
}

/** The declared return type of a function-like node, if it spells one. */
function fnTypeNode(fn: ts.Node): ts.TypeNode | undefined {
  return (fn as ts.Node & { type?: ts.TypeNode }).type;
}

/** The nearest enclosing function-like node (or undefined at module scope). */
function enclosingFunctionLike(node: ts.Node): ts.Node | undefined {
  let current = node.parent;
  while (current !== undefined) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isConstructorDeclaration(current) ||
      ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current)
    )
      return current;
    current = current.parent;
  }
  return undefined;
}

/** Whether an `export` modifier or an exported declaration list names this
 * binding. */
function exportsBinding(decl: ts.VariableDeclaration, symbol: ts.Symbol): boolean {
  if ((symbol.flags & ts.SymbolFlags.ExportValue) !== 0) return true;
  const statement = decl.parent?.parent;
  if (statement === undefined) return false;
  return (
    ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ??
    false
  );
}

/** The dynamic operand a lenient binding stores: the assertion's operand. */
export function lenientDynCastOperand(decl: ts.VariableDeclaration): ts.Expression | null {
  const cast = assertionInitializerOf(decl);
  return cast === null ? null : cast.expression;
}
