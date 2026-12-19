import * as ts from "../ts7/adapter.js";
import { locOf } from "../program.js";
import { DYN, type IrExpr, type IrStmt, type SrcLoc } from "../../ir/ir.js";
import type { Lowerer } from "./lowerer.js";
import { accessorCall, classMemberNameOf, type ClassInfo } from "./lower-classes.js";
import { checkedIterableSpread } from "./checked-iterable-spread.js";
import { classSymbolKeyOf } from "./symbol-fields.js";
import { classValueIsExactlyOwn, findStaticOn, staticMethodFunctionFor } from "./lower-classes.js";
import { usesStaticReceiver } from "./static-this.js";

/** A stable symbol method (a module-scope symbol, or a well-known symbol
 * such as `Symbol.iterator`) uses the same completed arguments and virtual
 * dispatch as a string-named class method. Runtime-selected keys stay on
 * the checked-property path. */
export function lowerClassSymbolMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  const access = call.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken || call.questionDotToken)
    return null;
  const type = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  // A class value calls a symbol-keyed STATIC method with the class as its
  // `this` (a `this`-reading body needs the receiver the detached value
  // cannot supply). `C[k]()` is a static call, exactly like `C.m()`.
  if (type?.kind === "classval") {
    const classInfo = lowerer.classes.get(type.className);
    const key = classSymbolKeyOf(lowerer, access.argumentExpression);
    const staticSlot = key?.fieldName ?? literalRegistrySlot(lowerer, access.argumentExpression);
    const found =
      classInfo && staticSlot !== null ? findStaticOn(lowerer, classInfo, staticSlot) : null;
    if (!classInfo || staticSlot === null) return null;
    if (!found?.method || !found.method.member.body) {
      // A symbol-keyed static METHOD in the class's runtime property table
      // (the table carries the class's symbol statics): `C[k]()` reads the
      // member through the class value and calls it with the receiver
      // class as `this`, so an inherited call answers the subclass's
      // statics and a `this`-reading body works. A detached read keeps the
      // bare method, exactly Node.
      const runtime = runtimeSymbolStaticMethod(lowerer, classInfo, staticSlot);
      if (runtime === null) return null;
      return lowerRuntimeSymbolStaticCall(lowerer, call, access, runtime, locOf(call));
    }
    const loc = locOf(call);
    if (usesStaticReceiver(found.method.member)) {
      if (!classValueIsExactlyOwn(lowerer, access.expression, classInfo))
        lowerer.unsupported(
          "SC1090",
          call,
          "receiver-dependent symbol-keyed static methods through a polymorphic class value",
        );
      const target = staticMethodFunctionFor(lowerer, call, classInfo, key!.fieldName);
      if (!target) return null;
      lowerer.noteEdge(target.fn);
      return {
        kind: "call",
        callee: target.fn,
        args: lowerer.completeArgs(call.arguments.nodes, target.params, loc, call),
        type: target.ret,
        loc,
      };
    }
    return null;
  }
  if (type?.kind !== "object") return null;
  const info = lowerer.classes.get(type.className);
  const key = classSymbolKeyOf(lowerer, access.argumentExpression);
  // Every spelling of a registry key is the same property, so a key that
  // names no binding (- or a binding whose identity the class recorded under
  // the literal spelling) still resolves by the slot name it spells.
  const slot = key?.fieldName ?? literalRegistrySlot(lowerer, access.argumentExpression);
  const name =
    (key ? info?.symbolMethods?.get(key.identity) : undefined) ??
    (slot !== null && info && lowerer.findMethodOn(info, slot) !== null ? slot : undefined) ??
    wellKnownSymbolMethod(lowerer, info, access.argumentExpression);
  if (!name) return null;
  const method = lowerer.findMethodOn(info ?? null, name);
  if (!method) return null;
  const loc = locOf(call);
  const receiver = lowerer.lowerExpr(access.expression);
  const args = lowerer.completeArgs(call.arguments.nodes, method.sig.params, loc, call);
  return accessorCall(lowerer, type.className, name, receiver, args, method.sig.ret, loc);
}

/** The nearest symbol-keyed static METHOD a class keeps in its runtime
 * property table, at or above `info`. */
function runtimeSymbolStaticMethod(
  lowerer: Lowerer,
  info: ClassInfo,
  slot: string,
): { declarer: ClassInfo; member: ts.MethodDeclaration } | null {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    // Only the NEAREST declaration of the slot decides: a native static
    // field (a function-valued wrapper, for one), accessor, or method is a
    // shadow the ordinary lowering must call, as JavaScript resolves the
    // subclass's own property before the base's.
    if (c.staticFields.some((field) => field.name === slot)) return null;
    if (
      c.staticMethods?.has(slot) === true ||
      c.staticMethods?.has(`get:${slot}`) === true ||
      c.staticMethods?.has(`set:${slot}`) === true ||
      c.genericStatics?.has(slot) === true
    )
      return null;
    let nearest: ts.ClassElement | undefined = undefined;
    for (const element of c.runtimeStatics ?? []) {
      const name = (element as { name?: ts.PropertyName }).name;
      if (name !== undefined && classMemberNameOf(lowerer, name) === slot) {
        nearest = element;
        break;
      }
    }
    if (nearest !== undefined)
      return ts.isMethodDeclaration(nearest) && nearest.body !== undefined
        ? { declarer: c, member: nearest }
        : null;
    if (c.declaredStatics?.has(slot) === true) return null;
  }
  return null;
}

/** `C[k](args)` for a symbol-keyed static method held in the class value's
 * runtime property table: evaluate the class value, then the key, read the
 * member, and call it with the class value as `this` — Node's static-call
 * semantics for a receiver-dependent body. Spread arguments flatten through
 * the checked iterable pack like every dynamic call. */
function lowerRuntimeSymbolStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.ElementAccessExpression,
  runtime: { declarer: ClassInfo; member: ts.MethodDeclaration },
  loc: SrcLoc,
): IrExpr {
  const receiverLocal = lowerer.declareHiddenLocal("%symbolStaticReceiver", DYN);
  const keyLocal = lowerer.declareHiddenLocal("%symbolStaticKey", DYN);
  const receiver: IrExpr = { kind: "varRef", localId: receiverLocal.id, type: DYN, loc };
  const key: IrExpr = { kind: "varRef", localId: keyLocal.id, type: DYN, loc };
  const spreads: { arg: number; what: string }[] = [];
  const args = call.arguments.nodes.map((argument, index): IrExpr => {
    if (!ts.isSpreadElement(argument)) return lowerer.lowerExprExpecting(argument, DYN);
    const spelling = ts.getTextOfNode(argument.expression);
    spreads.push({ arg: index, what: spelling });
    return checkedIterableSpread(lowerer, lowerer.lowerExpr(argument.expression), spelling, loc);
  });
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: receiverLocal.id,
      init: lowerer.coerceToExpected(lowerer.lowerExpr(access.expression), DYN),
      loc,
    },
    {
      kind: "varDecl",
      localId: keyLocal.id,
      init: lowerer.lowerExprExpecting(access.argumentExpression, DYN),
      loc,
    },
  ];
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "dynCall",
      callee: { kind: "dynKeyGet", value: receiver, key, type: DYN, loc },
      receiver,
      calleeName: ts.getTextOfNode(access),
      args,
      ...(spreads.length > 0 ? { spreads } : {}),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** The reserved slot name a key expression spells directly as a registry
 * key, `Symbol.for(<string literal>)`, or null. Every such spelling names
 * one property, so the slot is the same one a module-scope binding of the
 * name gets. */
export function literalRegistrySlot(lowerer: Lowerer, key: ts.Expression): string | null {
  let e = key;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e) || e.questionDotToken) return null;
  const callee = e.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.questionDotToken ||
    !ts.isIdentifier(callee.expression) ||
    !lowerer.isStdlibGlobal(callee.expression, "Symbol") ||
    !ts.isIdentifier(callee.name) ||
    callee.name.text !== "for"
  )
    return null;
  const arg = e.arguments.nodes[0];
  return arg !== undefined && ts.isStringLiteralLike(arg) && arg.text !== ""
    ? `%symbol:Symbol(${arg.text})`
    : null;
}

/** The `sym:<name>` method a well-known symbol key such as `Symbol.iterator`
 * names, when the class declares it as a method and the program cannot
 * replace it at run time (an instance property of that name, a prototype
 * write). */
function wellKnownSymbolMethod(
  lowerer: Lowerer,
  info: ClassInfo | undefined,
  key: ts.Expression,
): string | null {
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (!info || info.def.runtime || !ts.isPropertyAccessExpression(key)) return null;
  const member = lowerer.stdlibGlobalMember(key, "Symbol");
  if (member === null) return null;
  const name = `sym:${member}`;
  if (info.fields.has(name) || lowerer.replacedSymbolMethods.has(name)) return null;
  return name;
}
