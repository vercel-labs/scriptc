import * as ts from "../ts7/adapter.js";
import { BOOL, type IrExpr, type IrType, type SrcLoc } from "../../ir/ir.js";
import { varRef } from "../../ir/build.js";
import { findStaticOn, type ClassInfo } from "./lower-classes.js";
import type { Lowerer } from "./lowerer.js";

/** The classes whose static updates create an own property, by the checker
 * symbol id of the class the update's receiver names, each with the
 * updated members: the program-wide answer every pass of one round shares.
 * An update whose receiver does not name a class (an instance, a namespace,
 * a plain object) contributes nothing. */
export function staticOwnUpdates(
  moduleOrder: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
): ReadonlyMap<number, ReadonlySet<string>> {
  const updates = new Map<number, Set<string>>();
  const visit = (node: ts.Node): void => {
    const operand = updateOperand(node);
    if (operand !== null) {
      const access = ts.isPropertyAccessExpression(operand) ? operand : null;
      if (
        access !== null &&
        !access.questionDotToken &&
        !ts.isPrivateIdentifier(access.name) &&
        ts.isIdentifier(access.expression)
      ) {
        const key = classValueKey(checker, access.expression);
        if (key !== null) {
          const names = updates.get(key);
          if (names === undefined) updates.set(key, new Set([access.name.text]));
          else names.add(access.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const sf of moduleOrder) {
    if (sf.isDeclarationFile) continue;
    ts.forEachChild(sf, visit);
  }
  return updates;
}

/** The operand of a `++` or `--` update, and null for every other unary
 * expression (`-Sub.count` reads the field, it does not update it). */
function updateOperand(node: ts.Node): ts.Expression | null {
  if (ts.isPrefixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken
      ? node.operand
      : null;
  return ts.isPostfixUnaryExpression(node) ? node.operand : null;
}

/** The identity of the class a receiver expression names: `Sub` names its own
 * class, and an immutable alias (`const S = Sub`) names the class its
 * `typeof` type belongs to. Null for any receiver a class value does not
 * describe. */
function classValueKey(checker: ts.TypeChecker, receiver: ts.Expression): number | null {
  const deref = (symbol: ts.Symbol): ts.Symbol =>
    (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
  const found = checker.getSymbolAtLocation(receiver);
  if (found === undefined || found === null) return null;
  const symbol = deref(found);
  const isClass = (s: ts.Symbol): boolean =>
    s.declarations?.some((decl) => ts.isClassDeclaration(decl) || ts.isClassExpression(decl)) ===
    true;
  if (isClass(symbol)) return symbol.id;
  const declaration = symbol.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined
  )
    return null;
  const initializer = declaration.initializer;
  if (!ts.isIdentifier(initializer)) return null;
  const target = checker.getSymbolAtLocation(initializer);
  if (target === undefined || target === null) return null;
  const resolved = deref(target);
  return isClass(resolved) ? resolved.id : null;
}

/** The class value key (classValueKey) of a program class, which is the
 * class its name denotes. */
function classKeyOf(lowerer: Lowerer, info: ClassInfo): number | null {
  const name = info.decl?.name;
  if (name === undefined) return null;
  return classValueKey(lowerer.checker, name);
}

/** Whether the program updates `info`'s static `name` through a class name,
 * so that an own property on `info`'s class object can hold its value. */
export function staticOwnMayExist(lowerer: Lowerer, info: ClassInfo, name: string): boolean {
  if (info.localClass !== undefined || info.decl === null) return false;
  const key = classKeyOf(lowerer, info);
  if (key === null) return false;
  return lowerer.facts.staticOwnUpdates().get(key)?.has(name) === true;
}

export function staticOwnUpdatesBelow(lowerer: Lowerer, info: ClassInfo, name: string): boolean {
  return info.subclasses.some(
    (s) => staticOwnMayExist(lowerer, s, name) || staticOwnUpdatesBelow(lowerer, s, name),
  );
}

/** The storage of the own property an update creates on `info`'s class
 * object for the static field `name`: the flag that says the property
 * exists, and the value it holds. */
export function staticOwnGlobals(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  type: IrType,
): { flag: string; value: string } {
  const namer = lowerer.classNamer(info.decl!);
  const flag = `%g.s.${namer}.%own:${name}`;
  const value = `%g.s.${namer}.%ownValue:${name}`;
  if (!lowerer.globalsList.some((global) => global.id === flag))
    lowerer.globalsList.push({
      id: flag,
      name: `${info.def.jsName ?? namer}.${name} own property`,
      type: BOOL,
      mutable: true,
    });
  if (!lowerer.globalsList.some((global) => global.id === value))
    lowerer.globalsList.push({
      id: value,
      name: `${info.def.jsName ?? namer}.${name} own value`,
      type,
      mutable: true,
    });
  return { flag, value };
}

export function staticOwnOwners(
  lowerer: Lowerer,
  info: ClassInfo,
  declarer: ClassInfo,
  name: string,
): ClassInfo[] {
  const owners: ClassInfo[] = [];
  for (let c: ClassInfo | null = info; c !== null && c !== declarer; c = c.base)
    if (staticOwnMayExist(lowerer, c, name)) owners.push(c);
  return owners;
}

/** The value a read of the static field `found` through `info` answers: the
 * declaring class's global, or the own property of the nearest class between
 * `info` and the declarer that an update gave one. */
export function staticFieldReadValue(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  found: { declarer: ClassInfo; field: { globalId: string; type: IrType } },
  loc: SrcLoc,
): IrExpr {
  let value: IrExpr = varRef(found.field.globalId, found.field.type, loc);
  const owners = staticOwnOwners(lowerer, info, found.declarer, name);
  for (let i = owners.length - 1; i >= 0; i--) {
    const own = staticOwnGlobals(lowerer, owners[i]!, name, found.field.type);
    value = {
      kind: "ternary",
      cond: varRef(own.flag, BOOL, loc),
      then: varRef(own.value, found.field.type, loc),
      else_: value,
      type: found.field.type,
      loc,
    };
  }
  return value;
}

/** The update `Sub.count++` writes into `info`'s own property: the storage
 * and the field it stands for, or null when the update names the declaring
 * class (its own global) or cannot create a property. */
export function staticOwnUpdateTarget(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): {
  info: ClassInfo;
  own: { flag: string; value: string };
  found: { declarer: ClassInfo; field: { globalId: string; type: IrType } };
} | null {
  if (
    access.questionDotToken ||
    (!ts.isIdentifier(access.expression) && access.expression.kind !== ts.SyntaxKind.ThisKeyword)
  )
    return null;
  const info = lowerer.exactClassOfReceiver(access.expression);
  if (info === null) return null;
  const found = findStaticOn(lowerer, info, access.name.text);
  if (found?.field === undefined || found.declarer === info) return null;
  if (found.field.readonly) return null;
  if (!staticOwnMayExist(lowerer, info, access.name.text)) return null;
  return {
    info,
    own: staticOwnGlobals(lowerer, info, access.name.text, found.field.type),
    found: { declarer: found.declarer, field: found.field },
  };
}
