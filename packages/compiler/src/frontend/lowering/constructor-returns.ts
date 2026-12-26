/** Constructors that `return` a value.
 *
 * JavaScript's `new C()` answers the constructor's returned value when it
 * is an object (functions included) and the constructed `this` otherwise.
 * A primitive or bare return therefore keeps the ordinary lowering, which
 * evaluates the operand and drops it.
 *
 * A return whose value is an instance of the constructor's own class keeps
 * the class representation (`if (Single.instance) return
 * Single.instance;`). The return stores that instance in a per-class
 * result slot and every direct `new C()` takes it from there. Any other
 * object has no representation as a `C` instance. In TypeScript it refuses
 * at the return statement. In JavaScript the return stores the object in a
 * second per-class slot, the foreign result (`return factory(options)`,
 * the constructor of a builder library that answers a function), and the
 * construction decides: one whose result is an untyped value (`new
 * lib.Instance(options)` through a class value) answers the object, as
 * Node does; one whose result is typed as the class refuses there, at run
 * time, because that site has nowhere to hold it. A JavaScript value that
 * is an object only at run time (`any`) is tested when it returns: a
 * primitive answers the constructed instance, an instance of the class
 * takes the result slot, and any other object is the foreign result.
 *
 * `super()` from a subclass refuses: Node would rebind the subclass's
 * `this` to the returned instance. In JavaScript the refusal is a run-time
 * test after the call: an instance other than the subclass's own `this`
 * refuses, and the constructed instance itself (`return this.set(r, g,
 * b)`, where `set` answers `this`) continues. The same run-time test also
 * rejects a returned descendant that is not an instance: a subclass
 * constructor that returns anything other than an object or `undefined`
 * throws a TypeError (spec 10.2.2), where a base constructor ignores the
 * primitive. That TypeError covers every primitive, `null` included, and
 * is decided statically whenever the returned expression's type is one. */
import * as ts from "../ts7/adapter.js";
import { withoutParentheses } from "../outer-expressions.js";
import { dynUndefinedExpr, nodeThrowExpr, varRef } from "../../ir/build.js";
import {
  BOOL,
  DYN,
  type IrExpr,
  type IrGlobal,
  type IrLocal,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  typeKey,
  UNDEFINED_T,
  VOID,
} from "../../ir/ir.js";
import { unsupportedDiag } from "../../diagnostics/diagnostic.js";
import { isJsSourceFile, locOf } from "../program.js";
import type { ClassInfo } from "./lower-classes.js";
import type { Lowerer } from "./lowerer.js";

type ReturnKind = "instance" | "downcast" | "object" | "mixed" | "primitive";

/** Node's TypeError for a derived constructor that returns a primitive. */
const DERIVED_PRIMITIVE_RETURN = "Derived constructors may only return object or undefined";

export interface ConstructorReturnPlan {
  /** Returns whose value may be an object, by kind. Primitive and `this`
   * returns are absent: they keep the ordinary lowering. */
  returns: Map<ts.ReturnStatement, ReturnKind>;
  /** The result slot (`C | undefined`), present when some return yields an
   * instance of the class itself. */
  slot: IrGlobal | null;
  /** Set by a derived constructor's return of a non-`undefined` primitive.
   * The TypeError is raised where the construction returns (spec 10.2.2
   * raises it in [[Construct]], so a `try` in the body cannot catch it). */
  primitiveFlag: IrGlobal | null;
  /** JavaScript only: the object a return yielded that is no instance of
   * the class (`value`, meaningful while `set` holds), for the construction
   * that ran the constructor to answer or refuse. `at` is the first such
   * return, where a refusal reports. */
  foreign: { value: IrGlobal; set: IrGlobal; at: ts.ReturnStatement } | null;
}

const PRIMITIVE_FLAGS =
  ts.TypeFlags.Primitive | ts.TypeFlags.EnumLike | ts.TypeFlags.Void | ts.TypeFlags.Never;

/** Types whose values may be primitives or objects: open types, type
 * variables and intersections (a branded `string & { tag }` is a string). */
const OPEN_FLAGS =
  ts.TypeFlags.AnyOrUnknown | ts.TypeFlags.InstantiableNonPrimitive | ts.TypeFlags.Intersection;

/** Whether a value of this checker type can be an object: "never",
 * "always", or "maybe" (open types and primitive/object unions). */
function objectness(type: ts.Type): "never" | "always" | "maybe" {
  const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
  let primitive = false;
  let object = false;
  for (const part of parts) {
    if ((part.flags & OPEN_FLAGS) !== 0) return "maybe";
    if ((part.flags & PRIMITIVE_FLAGS) !== 0) primitive = true;
    else object = true;
  }
  if (!object) return "never";
  return primitive ? "maybe" : "always";
}

/** Whether every value of this checker type is JavaScript `undefined`
 * (`undefined`, `void`, `never`, or a union of those): the one primitive a
 * derived constructor may return. */
function alwaysUndefined(type: ts.Type): boolean {
  const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
  return parts.every(
    (part) =>
      (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never)) !== 0,
  );
}

/** `typeof <dyn>` comparing equal to `name` (`negated` inverts it). */
function dynTypeofIs(read: IrExpr, name: string, negated: boolean, loc: SrcLoc): IrExpr {
  return {
    kind: "strEq",
    negated,
    left: { kind: "libCall", fn: "dyn.typeof", args: [read], type: STRING, loc },
    right: { kind: "strLit", value: name, type: STRING, loc },
    type: BOOL,
    loc,
  };
}

/** The constructor's own `return <expr>` statements: nested functions,
 * arrows and classes have their own returns. */
function ownValueReturns(ctor: ts.ConstructorDeclaration): ts.ReturnStatement[] {
  const out: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLikeDeclaration(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) out.push(node);
    ts.forEachChild(node, visit);
  };
  if (ctor.body !== undefined) ts.forEachChild(ctor.body, visit);
  return out;
}

/** A return inside a `try` with a `finally` block: the finally block runs
 * after the result is stored and may throw past it. */
function insideFinallyTry(node: ts.Node, ctor: ts.ConstructorDeclaration): boolean {
  for (let p = node.parent; p !== undefined && p !== ctor; p = p.parent) {
    if (ts.isTryStatement(p) && p.finallyBlock !== undefined && !nodeWithin(node, p.finallyBlock))
      return true;
  }
  return false;
}

function nodeWithin(node: ts.Node, ancestor: ts.Node): boolean {
  return node.pos >= ancestor.pos && node.end <= ancestor.end;
}

/** A return inside a `finally` block: the completion of the `try` (or of a
 * `catch`) it belongs to is discarded, so a primitive return from there no
 * longer decides the construction. Only these returns can run while a
 * primitive return is pending. */
function insideFinallyBlock(node: ts.Node, ctor: ts.ConstructorDeclaration): boolean {
  for (let p = node.parent; p !== undefined && p !== ctor; p = p.parent) {
    if (ts.isTryStatement(p) && p.finallyBlock !== undefined && nodeWithin(node, p.finallyBlock))
      return true;
  }
  return false;
}

function instanceType(info: ClassInfo): IrType {
  return { kind: "object", className: info.def.name };
}

function isInstanceOf(lowerer: Lowerer, info: ClassInfo, type: IrType | null): boolean {
  if (type === null) return false;
  if (type.kind === "object") return type.className === info.def.name;
  if (type.kind !== "union") return false;
  const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
  return (
    arms.length === 2 &&
    arms.some((arm) => arm.kind === "object" && arm.className === info.def.name) &&
    arms.some((arm) => arm.kind === "undefinedT")
  );
}

/** Whether an expression always yields the receiver itself: `this`, or a
 * call `this.m(...)` / `super.m(...)` whose every implementation the
 * receiver can reach (the statically resolved method and, for `this`
 * calls, each subclass override) returns only `this`, a primitive, or
 * nothing (`return this.set(r, g, b)` with a chainable setter). Such a
 * return answers the constructed instance. Methods already being checked
 * count as returning `this` (their other returns decide). */
function returnsThis(
  lowerer: Lowerer,
  info: ClassInfo,
  node: ts.Expression,
  visiting: Set<ts.Node> = new Set(),
): boolean {
  let e = node;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e))
    e = e.expression;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (!ts.isCallExpression(e)) return false;
  const callee = withoutParentheses(e.expression);
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.questionDotToken !== undefined ||
    !ts.isIdentifier(callee.name)
  )
    return false;
  const receiver = withoutParentheses(callee.expression).kind;
  if (receiver !== ts.SyntaxKind.ThisKeyword && receiver !== ts.SyntaxKind.SuperKeyword)
    return false;
  const name = callee.name.text;
  const symbol = lowerer.checker.getSymbolAtLocation(callee.name);
  if (symbol === undefined) return false;
  const methods: ts.Node[] = [...symbol.declarations];
  if (receiver === ts.SyntaxKind.ThisKeyword) {
    const pending = [...info.subclasses];
    while (pending.length > 0) {
      const sub = pending.pop()!;
      pending.push(...sub.subclasses);
      for (const member of sub.decl?.members.nodes ?? []) {
        if (member.name === undefined || !ts.isIdentifier(member.name) || member.name.text !== name)
          continue;
        if (!ts.isMethodDeclaration(member)) return false;
        methods.push(member);
      }
    }
  }
  if (methods.length === 0) return false;
  for (const method of methods) {
    if (!ts.isMethodDeclaration(method) || method.body === undefined) return false;
    if (visiting.has(method)) continue;
    visiting.add(method);
    for (const ret of ownReturns(method.body)) {
      if (ret.expression === undefined) continue;
      if (objectness(lowerer.typeOf(ret.expression)) === "never") continue;
      if (!returnsThis(lowerer, info, ret.expression, visiting)) return false;
    }
  }
  return true;
}

/** A function body's own return statements (nested functions, arrows and
 * classes have their own). */
function ownReturns(body: ts.Node): ts.ReturnStatement[] {
  const out: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLikeDeclaration(node)) return;
    if (ts.isReturnStatement(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return out;
}

/** Whether `info` adds nothing to its base's runtime representation: no
 * fields, methods, accessors, generic methods or refused member slots, and
 * no array representation. A value of a class sharing the base then has
 * `info`'s full layout as a prefix, so the construction can answer it
 * through `info`'s static type. */
function addsNoRepresentation(info: ClassInfo): boolean {
  return (
    info.fieldOrder.length === 0 &&
    info.methods.size === 0 &&
    (info.genericMethods?.size ?? 0) === 0 &&
    (info.refusedMembers?.size ?? 0) === 0 &&
    info.def.arrayElem === undefined
  );
}

/** Whether a value of `mapped` can be read through `info`'s static type: it
 * shares `info`'s base (an ancestor, a sibling, or a descendant through
 * `info`) and `info` adds no layout of its own. */
function layoutCompatibleReturn(lowerer: Lowerer, info: ClassInfo, mapped: IrType | null): boolean {
  if (mapped?.kind !== "object" || mapped.className === info.def.name) return false;
  if (info.base === null || !addsNoRepresentation(info)) return false;
  const mappedInfo = lowerer.classes.get(mapped.className) ?? null;
  if (mappedInfo === null) return false;
  // An ancestor's instance reads through the wrapper's type exactly when no
  // class BETWEEN them adds a runtime representation: an intermediate class
  // with optional fields owns native slots the ancestor's allocation does not
  // have, so a typed read or write through the wrapper would run past the
  // object. Every class on the way up must add no representation; the
  // returned ancestor itself may (its members are what the wrapper inherits).
  let ancestor = false;
  for (let c: ClassInfo | null = info.base; c !== null; c = c.base) {
    if (c.def.name === mappedInfo.def.name) {
      ancestor = true;
      break;
    }
    if (!addsNoRepresentation(c)) return false;
  }
  if (ancestor) return true;
  // A sibling or a descendant that declares ANY representation of its own --
  // fields, methods, accessors (which land in `methods`), generic methods or
  // a refused member -- can shadow what the wrapper's static type resolves, so
  // dispatch would skip it (an authorization check, say). Refuse the return
  // instead of answering it through the wrapper's type.
  if (!addsNoRepresentation(mappedInfo)) return false;
  for (let c: ClassInfo | null = mappedInfo; c !== null; c = c.base) {
    if (c.def.name === info.base.def.name) return true;
  }
  return false;
}

/** Marks every class of `info`'s hierarchy non-exact: a value typed as any
 * of them may hold another class's instance, so teardown must dispatch
 * through the object's own class instead of calling the static type's
 * direct destructor. */
function markHierarchyNonExact(info: ClassInfo): void {
  let root = info;
  while (root.base !== null) root = root.base;
  const visit = (c: ClassInfo): void => {
    c.def.nonExact = true;
    for (const sub of c.subclasses) visit(sub);
  };
  visit(root);
}

/** The class symbol a checker type names: the target of a type reference, or
 * the type's own symbol. Null for a type no class declares. */
function classSymbolOf(lowerer: Lowerer, type: ts.Type): ts.Symbol | null {
  const target = type.isTypeReference() ? type.getTarget() : type;
  const symbol = target?.getSymbol() ?? null;
  return symbol?.declarations?.some((d) => ts.isClassDeclaration(d) || ts.isClassExpression(d))
    ? symbol
    : null;
}

/** Whether `type` is the class of `decl` or one of its descendants: a value
 * its constructor may answer as its own instance (`return this.set(...)`,
 * `return new Sub()`). */
function instanceOfClassOrDescendant(
  lowerer: Lowerer,
  type: ts.Type,
  decl: ts.ClassLikeDeclaration,
): boolean {
  const self = decl.name === undefined ? undefined : lowerer.checker.getSymbolAtLocation(decl.name);
  if (self === undefined) return false;
  const seen = new Set<ts.Symbol>();
  let symbol = classSymbolOf(lowerer, type);
  while (symbol !== null) {
    if (symbol === self) return true;
    if (seen.has(symbol)) return false;
    seen.add(symbol);
    const declared = lowerer.checker.getDeclaredTypeOfSymbol(symbol);
    if (!declared.isClassOrInterface()) return false;
    const bases = lowerer.checker.getBaseTypes(declared);
    symbol = bases && bases.length > 0 ? classSymbolOf(lowerer, bases[0]!) : null;
  }
  return false;
}

/** True when the class's constructor source can answer an object of ANOTHER
 * class in its hierarchy: a value `return` (not `this`, not inside a `try`
 * with a `finally`) whose checker type is a class that is neither the class
 * itself nor one of its descendants. The plan (constructorReturnPlan) marks
 * the hierarchy when such a return lowers; a call through the hierarchy may
 * lower first, so the marking is settled from the sources at collection
 * instead (markForeignConstructorHierarchy). */
export function constructorAnswersForeignObject(lowerer: Lowerer, info: ClassInfo): boolean {
  const ctor = info.ctor;
  if (ctor?.body === undefined || info.decl === null) return false;
  // A JavaScript foreign return keeps its own lowering (the construction's
  // foreign result), and a local class constructs through its environment:
  // neither marks the hierarchy.
  if (isJsSourceFile(ts.getSourceFileOfNode(ctor)) || info.localClass !== undefined) return false;
  for (const stmt of ownValueReturns(ctor)) {
    const value = withoutParentheses(stmt.expression!);
    if (value.kind === ts.SyntaxKind.ThisKeyword || insideFinallyTry(stmt, ctor)) continue;
    const type = lowerer.typeOf(value);
    const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
    const foreign = parts.some(
      (part) =>
        objectness(part) !== "never" &&
        classSymbolOf(lowerer, part) !== null &&
        !instanceOfClassOrDescendant(lowerer, part, info.decl!),
    );
    if (foreign) return true;
  }
  return false;
}

/** Settles the non-exact marking a class's constructor source implies, at
 * collection, before any call through the hierarchy lowers. The hierarchy
 * stays non-exact once marked. */
export function markForeignConstructorHierarchy(lowerer: Lowerer, info: ClassInfo): void {
  if (info.def.nonExact === true || info.base === null || info.generic) return;
  if (constructorAnswersForeignObject(lowerer, info)) markHierarchyNonExact(info);
}

export function constructorReturnPlan(
  lowerer: Lowerer,
  info: ClassInfo,
): ConstructorReturnPlan | null {
  const byClass = lowerer.constructorReturnPlans;
  const known = byClass.get(info.def.name);
  if (known !== undefined) return known;
  const ctor = info.ctor;
  let plan: ConstructorReturnPlan | null = null;
  if (ctor?.body !== undefined && info.decl !== null) {
    const returns = new Map<ts.ReturnStatement, ReturnKind>();
    for (const stmt of ownValueReturns(ctor)) {
      const value = withoutParentheses(stmt.expression!);
      if (returnsThis(lowerer, info, value)) continue;
      const type = lowerer.typeOf(value);
      const shape = objectness(type);
      if (shape === "never") {
        // A derived constructor that returns a primitive throws a TypeError
        // (spec 10.2.2); `undefined` is the one allowed primitive, and a
        // base constructor ignores every primitive.
        if (info.base !== null && !alwaysUndefined(type)) returns.set(stmt, "primitive");
        continue;
      }
      // Local classes construct through their own environment, which has
      // no result slot.
      const mapped = lowerer.mapTypeOf(type);
      const instance =
        info.localClass === undefined &&
        !insideFinallyTry(stmt, ctor) &&
        isInstanceOf(lowerer, info, mapped);
      // A returned instance of an ancestor class whose representation the
      // class chain does not extend (the structural `class ErrorView extends
      // Error {}` returning an Error): the object the construction answers
      // keeps its own class, and the descendant's static type reads the same
      // layout. Node's identity, prototype and `instanceof` answer for the
      // returned object, which is the ancestor's.
      const downcast =
        !instance &&
        info.localClass === undefined &&
        !isJsSourceFile(ts.getSourceFileOfNode(ctor)) &&
        !insideFinallyTry(stmt, ctor) &&
        layoutCompatibleReturn(lowerer, info, mapped);
      if (downcast) markHierarchyNonExact(info);
      returns.set(
        stmt,
        instance ? "instance" : downcast ? "downcast" : shape === "always" ? "object" : "mixed",
      );
    }
    if (returns.size > 0) {
      let slot: IrGlobal | null = null;
      // A JavaScript value typed only at run time may hold an instance of
      // the class too (`if (C.instance) return C.instance;`).
      const runtimeInstance =
        info.localClass === undefined &&
        isJsSourceFile(ts.getSourceFileOfNode(ctor)) &&
        [...returns].some(([stmt, kind]) => kind === "mixed" && !insideFinallyTry(stmt, ctor));
      if (
        [...returns.values()].some((kind) => kind === "instance" || kind === "downcast") ||
        runtimeInstance
      ) {
        slot = {
          id: `%g.${info.def.name}.%constructorResult`,
          name: `${info.def.name}.%constructorResult`,
          type: lowerer.withUndefinedArm(instanceType(info)),
          mutable: true,
        };
        lowerer.globalsList.push(slot);
      }
      let primitiveFlag: IrGlobal | null = null;
      const kinds = [...returns.values()];
      // A JavaScript `any` return may be a primitive at run time, and a
      // derived constructor's primitive return throws (see mayReturnPrimitive).
      const mayPrimitive =
        info.base !== null &&
        (kinds.includes("primitive") ||
          (kinds.includes("mixed") && isJsSourceFile(ts.getSourceFileOfNode(ctor))));
      if (mayPrimitive) {
        primitiveFlag = {
          id: `%g.${info.def.name}.%constructorPrimitive`,
          name: `${info.def.name}.%constructorPrimitive`,
          type: BOOL,
          mutable: true,
        };
        lowerer.globalsList.push(primitiveFlag);
      }
      // A JavaScript return that may yield an object of another kind keeps
      // it for the construction. A return inside a `try` with a `finally`
      // block is not final (the block may replace it), and a local class
      // constructs through its own environment: both keep the refusal.
      let foreign: ConstructorReturnPlan["foreign"] = null;
      const foreignAt =
        info.localClass === undefined && isJsSourceFile(ts.getSourceFileOfNode(ctor))
          ? [...returns].find(
              ([stmt, kind]) =>
                (kind === "object" || kind === "mixed") && !insideFinallyTry(stmt, ctor),
            )
          : undefined;
      if (foreignAt !== undefined) {
        foreign = {
          value: {
            id: `%g.${info.def.name}.%constructorForeign`,
            name: `${info.def.name}.%constructorForeign`,
            type: DYN,
            mutable: true,
          },
          set: {
            id: `%g.${info.def.name}.%constructorForeignSet`,
            name: `${info.def.name}.%constructorForeignSet`,
            type: BOOL,
            mutable: true,
          },
          at: foreignAt[0],
        };
        lowerer.globalsList.push(foreign.value, foreign.set);
      }
      plan = { returns, slot, primitiveFlag, foreign };
    }
  }
  // A class whose base's constructor can return an existing instance: its
  // `super()` rebinds `this` to that instance when it already is one of the
  // class being constructed (reboundSuperResult), and the constructor
  // publishes the instance it ends with in the class's own result slot, for
  // the construction and for a subclass's `super()` to read.
  if (
    plan?.slot == null &&
    info.localClass === undefined &&
    rebindingBase(lowerer, info) !== null
  ) {
    const slot: IrGlobal = {
      id: `%g.${info.def.name}.%constructorResult`,
      name: `${info.def.name}.%constructorResult`,
      type: lowerer.withUndefinedArm(instanceType(info)),
      mutable: true,
    };
    lowerer.globalsList.push(slot);
    plan =
      plan === null
        ? { returns: new Map(), slot, primitiveFlag: null, foreign: null }
        : { ...plan, slot };
  }
  byClass.set(info.def.name, plan);
  return plan;
}

/** The nearest base of `info` whose constructor can answer an existing
 * instance (a result slot of its own or inherited), or null. */
export function rebindingBase(lowerer: Lowerer, info: ClassInfo): ClassInfo | null {
  const base = info.base;
  if (base === null || base.def.runtime) return null;
  return constructorReturnPlan(lowerer, base)?.slot != null ? base : null;
}

/** Whether the checked-dynamic `value` wraps an instance of `info` or of a
 * class below it. */
function instanceBrandTest(info: ClassInfo, value: IrExpr, loc: SrcLoc): IrExpr {
  const classes: ClassInfo[] = [];
  const visit = (cls: ClassInfo): void => {
    if (cls.localClass === undefined) classes.push(cls);
    for (const sub of cls.subclasses) visit(sub);
  };
  visit(info);
  return classes
    .map((cls): IrExpr => ({
      kind: "libCall",
      fn: "dyn.typedRefBrandIs",
      args: [value, { kind: "strLit", value: typeKey(instanceType(cls)), type: STRING, loc }],
      type: BOOL,
      loc,
    }))
    .reduce((left, right) => ({ kind: "logical", op: "||", left, right, type: BOOL, loc }));
}

function foreignObjectFeature(info: ClassInfo): string {
  const display = info.def.name.replace(/^%|^%m\d+\./, "");
  return `returning an object other than an instance of the class from a constructor (Node's 'new ${display}()' answers the returned object, which has no representation as a '${display}' instance)`;
}

/** `return <expr>` inside a class constructor whose value may be an
 * object. Null when the statement keeps the ordinary lowering. */
/** Records that this construction's answer is the value the constructor
 * returned, so a `finally` that runs afterwards leaves the published
 * instance alone (lower-classes.ts constructorEpilogue). */
function markValueReturn(lowerer: Lowerer, loc: SrcLoc): IrStmt[] {
  const flag = lowerer.ctx.constructorValueReturn;
  if (flag === undefined) return [];
  return [
    {
      kind: "assign",
      localId: flag.id,
      value: { kind: "boolLit", value: true, type: BOOL, loc },
      loc,
    },
  ];
}

export function lowerConstructorReturn(lowerer: Lowerer, stmt: ts.ReturnStatement): IrStmt | null {
  const info = lowerer.currentClass;
  if (info === null || info.ctor === null || stmt.expression === undefined) return null;
  let fn: ts.Node | undefined = stmt.parent;
  while (fn !== undefined && !ts.isFunctionLike(fn) && !ts.isClassLikeDeclaration(fn))
    fn = fn.parent;
  if (fn !== info.ctor) return null;
  const plan = constructorReturnPlan(lowerer, info);
  const kind = plan?.returns.get(stmt);
  if (plan === null || kind === undefined) return null;
  const loc = locOf(stmt);
  if (kind === "instance" || kind === "downcast") {
    // The layout-compatible reinterpret: the class chain adds nothing to the
    // returned instance's ancestor representation, so the object's own class
    // (the ancestor) is the right answer and the class-membership guard a
    // downcast would apply does not hold for it.
    const lowered: IrExpr =
      kind === "downcast"
        ? {
            kind: "downcast",
            value: lowerer.lowerExpr(stmt.expression),
            type: { kind: "object", className: info.def.name },
            noGuard: true,
            loc: locOf(stmt.expression),
          }
        : lowerer.lowerExpr(stmt.expression);
    const value = lowerer.coerceInto(stmt.expression, lowered, plan.slot!.type);
    return {
      kind: "block",
      body: [
        { kind: "assign", localId: plan.slot!.id, value, loc },
        ...(insideFinallyBlock(stmt, info.ctor) ? clearPrimitiveFlag(plan, loc) : []),
        ...markValueReturn(lowerer, loc),
        { kind: "return", value: null, loc },
      ],
      loc,
    };
  }
  if (kind === "primitive") {
    return lowerDerivedPrimitiveReturn(lowerer, stmt, plan.primitiveFlag!, loc);
  }
  const feature = foreignObjectFeature(info);
  // The foreign result slot takes this return's object when the return is
  // final (constructorReturnPlan).
  const foreign = plan.foreign !== null && !insideFinallyTry(stmt, info.ctor) ? plan.foreign : null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(stmt)) || (kind === "object" && foreign === null))
    lowerer.unsupported("SC1090", stmt, feature);
  // A JavaScript value that is an object only sometimes: a primitive
  // still answers the constructed instance, an instance of the class takes
  // the result slot, and any other object is the foreign result.
  const value = lowerer.coerceToExpected(lowerer.lowerExpr(stmt.expression), DYN);
  if (value.type.kind !== "dyn") lowerer.unsupported("SC1090", stmt, feature);
  const held = lowerer.declareHiddenLocal("%returned", DYN);
  const read = varRef(held.id, DYN, loc);
  const typeOf: IrExpr = { kind: "libCall", fn: "dyn.typeof", args: [read], type: STRING, loc };
  const typeIs = (name: string): IrExpr => ({
    kind: "strEq",
    negated: false,
    left: typeOf,
    right: { kind: "strLit", value: name, type: STRING, loc },
    type: BOOL,
    loc,
  });
  // What an object of another kind does: the foreign result slot keeps it
  // for the construction, or (a return that is not final) it refuses here.
  let otherObject: IrStmt[];
  if (foreign !== null) {
    otherObject = [
      { kind: "assign", localId: foreign.value.id, value: read, loc },
      {
        kind: "assign",
        localId: foreign.set.id,
        value: { kind: "boolLit", value: true, type: BOOL, loc },
        loc,
      },
      ...(insideFinallyBlock(stmt, info.ctor) ? clearPrimitiveFlag(plan, loc) : []),
      ...markValueReturn(lowerer, loc),
      { kind: "return", value: null, loc },
    ];
  } else {
    const diag = unsupportedDiag("SC1090", loc, feature);
    lowerer.runtimeFences.push(diag);
    const sf = ts.getSourceFileOfNode(stmt);
    const line = ts.getLineAndCharacterOfPosition(sf, loc.start).line + 1;
    otherObject = [
      {
        kind: "runtimeFence",
        code: diag.code,
        message: `${diag.message} [${diag.code} at ${loc.file}:${line}]`,
        loc,
      },
    ];
  }
  return {
    kind: "block",
    body: [
      { kind: "varDecl", localId: held.id, init: value, loc },
      {
        kind: "if",
        // null answers "object" and is falsy; every object is truthy. A
        // value the checker types as an object always is one.
        cond:
          kind === "object"
            ? { kind: "boolLit", value: true, type: BOOL, loc }
            : {
                kind: "logical",
                op: "||",
                left: typeIs("function"),
                right: {
                  kind: "logical",
                  op: "&&",
                  left: typeIs("object"),
                  right: lowerer.ensureBool(read, stmt.expression),
                  type: BOOL,
                  loc,
                },
                type: BOOL,
                loc,
              },
        then: [
          ...(plan.slot !== null && !insideFinallyTry(stmt, info.ctor)
            ? [
                {
                  kind: "if" as const,
                  // An instance of the class or of a class below it.
                  cond: instanceBrandTest(info, read, loc),
                  then: [
                    {
                      kind: "assign" as const,
                      localId: plan.slot.id,
                      value: lowerer.coerceToExpected(
                        lowerer.coerceToExpected(read, instanceType(info)),
                        plan.slot.type,
                      ),
                      loc,
                    },
                    ...(insideFinallyBlock(stmt, info.ctor) ? clearPrimitiveFlag(plan, loc) : []),
                    ...markValueReturn(lowerer, loc),
                    { kind: "return" as const, value: null, loc },
                  ],
                  else_: null,
                  loc,
                },
              ]
            : []),
          ...otherObject,
        ],
        else_: null,
        loc,
      },
      // A derived constructor's non-object result must be `undefined`; any
      // other primitive (null answers "object" here) throws once the
      // construction returns. A base constructor keeps the constructed
      // instance. The flag records this return's own answer, so a `finally`
      // that overrides an earlier primitive return with `undefined` clears
      // it.
      ...(plan.primitiveFlag !== null && info.base !== null
        ? [
            {
              kind: "assign" as const,
              localId: plan.primitiveFlag.id,
              value: dynTypeofIs(read, "undefined", true, loc),
              loc,
            },
          ]
        : []),
      // A value that is not an object answers the constructed `this`
      // (spec 10.2.2). A constructor whose `this` a base rebound publishes
      // that instance here, exactly as a bare return does.
      ...(lowerer.ctx.constructorEpilogue?.("return") ?? []),
      { kind: "return", value: null, loc },
    ],
    loc,
  };
}

/** `return <primitive>` in a derived constructor: the operand is evaluated
 * for its side effects, then the flag records whether a non-`undefined`
 * value is pending, and the return completes normally. The error is raised
 * where the construction returns, because [[Construct]] raises it there: a
 * `try` or `catch` inside the constructor body cannot observe it, and a
 * `finally` block still runs first. A base constructor's primitive return is
 * ignored, so only a derived class reaches this. */
function lowerDerivedPrimitiveReturn(
  lowerer: Lowerer,
  stmt: ts.ReturnStatement,
  flag: IrGlobal,
  loc: SrcLoc,
): IrStmt {
  const value = lowerer.coerceToExpected(lowerer.lowerExpr(stmt.expression!), DYN);
  const held = lowerer.declareHiddenLocal("%returned", DYN);
  const read = varRef(held.id, DYN, loc);
  return {
    kind: "block",
    body: [
      { kind: "varDecl", localId: held.id, init: value, loc },
      { kind: "assign", localId: flag.id, value: dynTypeofIs(read, "undefined", true, loc), loc },
      { kind: "return", value: null, loc },
    ],
    loc,
  };
}

/** Whether this class's constructor may record a derived primitive return.
 * A cheap static filter: only these classes need the flag cleared on entry,
 * and only they pay for computing the whole plan before their body lowers. */
function mayReturnPrimitive(lowerer: Lowerer, info: ClassInfo): boolean {
  const ctor = info.ctor;
  if (info.base === null || ctor?.body === undefined || info.decl === null) return false;
  const js = isJsSourceFile(ts.getSourceFileOfNode(ctor));
  for (const stmt of ownValueReturns(ctor)) {
    const value = withoutParentheses(stmt.expression!);
    if (returnsThis(lowerer, info, value)) continue;
    const type = lowerer.typeOf(value);
    const shape = objectness(type);
    if (shape === "maybe" && js) return true;
    if (shape === "never" && !alwaysUndefined(type)) return true;
  }
  return false;
}

/** The flag that a construction of exactly class `C` reads after the
 * constructor returns, or null. Clearing it on entry keeps an abandoned
 * construction (a `finally` that throws after the primitive return) from
 * leaking into the next one. */
export function constructorPrimitiveFlag(lowerer: Lowerer, info: ClassInfo): IrGlobal | null {
  if (!mayReturnPrimitive(lowerer, info)) return null;
  return constructorReturnPlan(lowerer, info)?.primitiveFlag ?? null;
}

/** The assignment that drops a pending derived primitive return. */
function clearFlag(flag: IrGlobal, loc: SrcLoc): IrStmt {
  return {
    kind: "assign",
    localId: flag.id,
    value: { kind: "boolLit", value: false, type: BOOL, loc },
    loc,
  };
}

function clearPrimitiveFlag(plan: ConstructorReturnPlan, loc: SrcLoc): IrStmt[] {
  return plan.primitiveFlag === null ? [] : [clearFlag(plan.primitiveFlag, loc)];
}

/** The statements a `return` needs before it leaves the constructor with a
 * value of its own: a `finally` block that overrides an earlier primitive
 * return replaces that completion, so `try { return 1 } finally { return; }`
 * constructs normally in Node. Empty for a return that is not the
 * constructor's own, for a return outside a `finally` block, or for a class
 * that records no flag. */
export function clearPendingPrimitiveReturn(lowerer: Lowerer, stmt: ts.ReturnStatement): IrStmt[] {
  const info = lowerer.currentClass;
  if (info === null || info.ctor === null) return [];
  let fn: ts.Node | undefined = stmt.parent;
  while (fn !== undefined && !ts.isFunctionLike(fn) && !ts.isClassLikeDeclaration(fn))
    fn = fn.parent;
  if (fn !== info.ctor || !insideFinallyBlock(stmt, info.ctor)) return [];
  const flag = constructorPrimitiveFlag(lowerer, info);
  return flag === null ? [] : [clearFlag(flag, locOf(stmt))];
}

/** Node's TypeError for a construction whose derived constructor recorded a
 * primitive return, as a statement. */
function throwPendingPrimitiveReturn(flag: IrGlobal, loc: SrcLoc): IrStmt[] {
  return [
    clearFlag(flag, loc),
    { kind: "exprStmt", expr: nodeThrowExpr(1, "", DERIVED_PRIMITIVE_RETURN, VOID, loc), loc },
  ];
}

/** The value of a construction of exactly class `C`: the constructed
 * instance, or the instance the constructor returned. Unchanged for
 * classes without a result slot. The slot is read and cleared by a
 * per-class helper, so every construction site (direct `new`, class
 * values, the checked dynamic dispatchers) shares one protocol. */
export function constructedValue(lowerer: Lowerer, info: ClassInfo, constructed: IrExpr): IrExpr {
  const plan = constructorReturnPlan(lowerer, info);
  const slot = plan?.slot ?? null;
  const flag = plan?.primitiveFlag ?? null;
  const foreign = plan?.foreign ?? null;
  if (slot === null && flag === null && foreign === null) return constructed;
  const loc = constructed.loc;
  const type = instanceType(info);
  const name = `%${info.def.name}.%constructed`;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const instance = { id: "instance.0", name: "instance", type, mutable: false };
    const returned = {
      id: "returned.0",
      name: "returned",
      type: slot?.type ?? type,
      mutable: false,
    };
    lowerer.liftedFns.push({
      name,
      params: [{ localId: instance.id, name: instance.name, type }],
      returnType: type,
      locals: slot === null ? [instance] : [instance, returned],
      body: [
        ...(slot === null
          ? []
          : [
              {
                kind: "varDecl" as const,
                localId: returned.id,
                init: varRef(slot.id, slot.type, loc),
                loc,
              },
              {
                kind: "assign" as const,
                localId: slot.id,
                value: lowerer.wrappedUndefined(slot.type, loc)!,
                loc,
              },
            ]),
        // The pending TypeError a derived constructor's primitive return
        // recorded, raised here: [[Construct]] raises it after the body.
        ...(flag === null
          ? []
          : [
              {
                kind: "if" as const,
                cond: varRef(flag.id, BOOL, loc),
                then: throwPendingPrimitiveReturn(flag, loc),
                else_: null,
                loc,
              },
            ]),
        // The result here is typed as the class, which cannot hold an
        // object of another kind: the construction refuses.
        ...(foreign === null ? [] : [foreignResultRefusal(lowerer, info, foreign)]),
        {
          kind: "return",
          value:
            slot === null
              ? varRef(instance.id, type, loc)
              : {
                  kind: "orDefault",
                  left: varRef(returned.id, slot.type, loc),
                  right: varRef(instance.id, type, loc),
                  type,
                  loc,
                },
          loc,
        },
      ],
      loc,
    });
  }
  const call: IrExpr = { kind: "call", callee: name, args: [constructed], type, loc };
  return slot === null ? call : beforeConstruction(lowerer, [slot], call, loc);
}

/** `read` (a construction that reads the result `slots` after it runs)
 * with the slots cleared first: a construction abandoned after its
 * constructor published an instance (a `finally` that throws after the
 * return) leaves its slot set, and this construction must not answer it. */
function beforeConstruction(
  lowerer: Lowerer,
  slots: IrGlobal[],
  read: IrExpr,
  loc: SrcLoc,
): IrExpr {
  return {
    kind: "seqExpr",
    stmts: slots.map((slot) => ({
      kind: "assign" as const,
      localId: slot.id,
      value: lowerer.wrappedUndefined(slot.type, loc)!,
      loc,
    })),
    result: read,
    type: read.type,
    loc,
  };
}

/** The statements that drop the foreign result a constructor recorded. */
function clearForeignResult(
  foreign: NonNullable<ConstructorReturnPlan["foreign"]>,
  loc: SrcLoc,
): IrStmt[] {
  return [
    {
      kind: "assign",
      localId: foreign.set.id,
      value: { kind: "boolLit", value: false, type: BOOL, loc },
      loc,
    },
    { kind: "assign", localId: foreign.value.id, value: dynUndefinedExpr(loc), loc },
  ];
}

/** A construction whose result is typed as the class, after a constructor
 * that recorded a foreign result: the refusal the return statement used to
 * carry, raised where the result has nowhere to go. It reports at the
 * return (once per class), like any refusal deferred to run time. */
function foreignResultRefusal(
  lowerer: Lowerer,
  info: ClassInfo,
  foreign: NonNullable<ConstructorReturnPlan["foreign"]>,
  message = foreignObjectFeature(info),
): IrStmt {
  const loc = locOf(foreign.at);
  const diag = unsupportedDiag("SC1090", loc, message);
  if (!lowerer.runtimeFences.some((d) => d.message === diag.message && d.loc.start === loc.start))
    lowerer.runtimeFences.push(diag);
  const line =
    ts.getLineAndCharacterOfPosition(ts.getSourceFileOfNode(foreign.at), loc.start).line + 1;
  return {
    kind: "if",
    cond: varRef(foreign.set.id, BOOL, loc),
    then: [
      ...clearForeignResult(foreign, loc),
      {
        kind: "runtimeFence",
        code: diag.code,
        message: `${diag.message} [${diag.code} at ${loc.file}:${line}]`,
        loc,
      },
    ],
    else_: null,
    loc,
  };
}

/** The value of a construction of exactly class `C` where the result is an
 * untyped value (the dispatchers behind `new value(...)` for a class held
 * in an untyped binding): the object the constructor returned when it is
 * of another kind, as in Node, and otherwise the constructed or returned
 * instance, boxed. Classes without a foreign result slot box
 * `constructedValue`'s answer. */
export function constructedDynValue(
  lowerer: Lowerer,
  info: ClassInfo,
  constructed: IrExpr,
): IrExpr {
  const plan = constructorReturnPlan(lowerer, info);
  const foreign = plan?.foreign ?? null;
  if (plan === null || foreign === null)
    return lowerer.coerceToExpected(constructedValue(lowerer, info, constructed), DYN);
  const slot = plan.slot;
  const flag = plan.primitiveFlag;
  const loc = constructed.loc;
  const type = instanceType(info);
  const name = `%${info.def.name}.%constructedDyn`;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const instance = { id: "instance.0", name: "instance", type, mutable: false };
    const returned = {
      id: "returned.0",
      name: "returned",
      type: slot?.type ?? type,
      mutable: false,
    };
    const other = { id: "other.0", name: "other", type: DYN, mutable: false };
    const own: IrExpr =
      slot === null
        ? varRef(instance.id, type, loc)
        : {
            kind: "orDefault",
            left: varRef(returned.id, slot.type, loc),
            right: varRef(instance.id, type, loc),
            type,
            loc,
          };
    lowerer.liftedFns.push({
      name,
      params: [{ localId: instance.id, name: instance.name, type }],
      returnType: DYN,
      locals: slot === null ? [instance, other] : [instance, returned, other],
      body: [
        ...(slot === null
          ? []
          : [
              {
                kind: "varDecl" as const,
                localId: returned.id,
                init: varRef(slot.id, slot.type, loc),
                loc,
              },
              {
                kind: "assign" as const,
                localId: slot.id,
                value: lowerer.wrappedUndefined(slot.type, loc)!,
                loc,
              },
            ]),
        ...(flag === null
          ? []
          : [
              {
                kind: "if" as const,
                cond: varRef(flag.id, BOOL, loc),
                then: throwPendingPrimitiveReturn(flag, loc),
                else_: null,
                loc,
              },
            ]),
        {
          kind: "if",
          cond: varRef(foreign.set.id, BOOL, loc),
          then: [
            { kind: "varDecl", localId: other.id, init: varRef(foreign.value.id, DYN, loc), loc },
            ...clearForeignResult(foreign, loc),
            { kind: "return", value: varRef(other.id, DYN, loc), loc },
          ],
          else_: null,
          loc,
        },
        { kind: "return", value: lowerer.coerceToExpected(own, DYN), loc },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [constructed], type: DYN, loc };
}

/** The flag a constructor that can record a foreign result clears on entry,
 * so that a construction which never reads it (one that unwound) leaves
 * nothing for the next. Null for every other class; the test is cheap
 * (JavaScript, and a constructor with a `return <value>` of its own) so
 * that other classes do not pay for the plan before their body lowers. */
export function constructorForeignFlag(lowerer: Lowerer, info: ClassInfo): IrGlobal | null {
  const ctor = info.ctor;
  if (ctor?.body === undefined || info.decl === null || info.localClass !== undefined) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(ctor))) return null;
  if (ownValueReturns(ctor).length === 0) return null;
  return constructorReturnPlan(lowerer, info)?.foreign?.set ?? null;
}

/** A construction through a class value whose static class is `info`: the
 * value holds `info` itself or a descendant. Descendants of a class with a
 * result slot refuse at their `super()`, so only `info`'s own slot can
 * apply; a descendant with its own slot has no static home here. */
export function constructedFromValue(
  lowerer: Lowerer,
  info: ClassInfo,
  constructed: IrExpr,
  blame: ts.Node,
): IrExpr {
  const pending = [...info.subclasses];
  // Descendants whose constructor can end with an instance other than the
  // one the construction allocated publish it in their result slot; the
  // construction takes it from the slot of the class it built.
  const slotted: ClassInfo[] = [];
  while (pending.length > 0) {
    const sub = pending.pop()!;
    pending.push(...sub.subclasses);
    const plan = constructorReturnPlan(lowerer, sub);
    if (plan === null || (plan.primitiveFlag === null && plan.foreign === null)) {
      if (plan?.slot != null) slotted.push(sub);
      continue;
    }
    const display = sub.def.name.replace(/^%|^%m\d+\./, "");
    lowerer.unsupported(
      "SC1090",
      blame,
      plan.primitiveFlag !== null
        ? `constructing through a class value that may hold '${display}', whose constructor can return a primitive`
        : `constructing through a class value that may hold '${display}', whose constructor can return an object of another kind`,
    );
  }
  const value = constructedValue(lowerer, info, constructed);
  if (slotted.length === 0) return value;
  const loc = constructed.loc;
  const type = instanceType(info);
  const name = `%${info.def.name}.%constructedFromValue`;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const instance = { id: "instance.0", name: "instance", type, mutable: false };
    const body: IrStmt[] = [];
    const locals: IrLocal[] = [instance];
    slotted.forEach((sub, index) => {
      const slot = constructorReturnPlan(lowerer, sub)!.slot!;
      const subType = instanceType(sub);
      const held = { id: `held${index}.0`, name: `held${index}`, type: slot.type, mutable: false };
      locals.push(held);
      body.push(
        { kind: "varDecl", localId: held.id, init: varRef(slot.id, slot.type, loc), loc },
        {
          kind: "if",
          cond: {
            kind: "logical",
            op: "&&",
            // The slot answers this construction only when the object this
            // construction allocated is that descendant: a sibling class
            // constructed and abandoned while the arguments ran leaves its
            // own slot set, and that instance is not this one.
            left: {
              kind: "instanceOf",
              value: varRef(instance.id, type, loc),
              className: sub.def.name,
              type: BOOL,
              loc,
            },
            right: {
              kind: "unionIsTag",
              unionId: (slot.type as Extract<IrType, { kind: "union" }>).unionId,
              tag: lowerer.armTag(
                (slot.type as Extract<IrType, { kind: "union" }>).unionId,
                UNDEFINED_T,
              ),
              negated: true,
              value: varRef(held.id, slot.type, loc),
              type: BOOL,
              loc,
            },
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "assign",
              localId: slot.id,
              value: lowerer.wrappedUndefined(slot.type, loc)!,
              loc,
            },
            {
              kind: "return",
              value: lowerer.upcastTo(
                {
                  kind: "orDefault",
                  left: varRef(held.id, slot.type, loc),
                  right: {
                    kind: "downcast",
                    value: varRef(instance.id, type, loc),
                    type: subType,
                    loc,
                  },
                  type: subType,
                  loc,
                },
                info.def.name,
              ),
              loc,
            },
          ],
          else_: null,
          loc,
        },
      );
    });
    body.push({ kind: "return", value: varRef(instance.id, type, loc), loc });
    lowerer.liftedFns.push({
      name,
      params: [{ localId: instance.id, name: instance.name, type }],
      returnType: type,
      locals,
      body,
      loc,
    });
  }
  return beforeConstruction(
    lowerer,
    slotted.map((sub) => constructorReturnPlan(lowerer, sub)!.slot!),
    { kind: "call", callee: name, args: [value], type, loc },
    loc,
  );
}

/** `super()` into a class with a result slot, from the constructor of
 * class `sub`: `call` runs the base constructor over `self` (the
 * subclass's `this`, upcast to the base). Node rebinds the subclass's
 * `this` to an instance the base constructor returns. The rebinding is
 * exact when that instance already is an instance of `sub` (made as the
 * class or a class below it): a per-subclass helper reads and clears
 * the base's slot after the call and answers it, and `rebind` (the
 * subclass constructor's `this`, mutable for this) takes it, so the rest
 * of the constructor (the subclass's field initializers included) runs on
 * it. Any other returned instance has no representation as a `sub`
 * instance and refuses at run time. A function-local class constructs
 * through its own environment, which has no result slot (`rebind` null):
 * it keeps the earlier contract, refused in TypeScript and, in JavaScript,
 * refused at run time unless the base returned the subclass's own `this`.
 * Unchanged for bases without a result slot. */
export function superIntoResultSlot(
  lowerer: Lowerer,
  base: ClassInfo,
  sub: ClassInfo,
  call: IrStmt,
  self: IrExpr,
  blame: ts.Node,
  rebind: IrLocal | null,
): IrStmt {
  const plan = constructorReturnPlan(lowerer, base);
  const slot = plan?.slot ?? null;
  const flag = plan?.primitiveFlag ?? null;
  const foreign = plan?.foreign ?? null;
  if (plan === null || (slot === null && flag === null && foreign === null)) return call;
  const display = base.def.name.replace(/^%|^%m\d+\./, "");
  const subDisplay = sub.def.name.replace(/^%|^%m\d+\./, "");
  // A TypeScript subclass of a class with a primitive return refuses here.
  // A foreign result alone is tested at run time in either language, as the
  // base's own return was before it had a slot.
  if (!isJsSourceFile(ts.getSourceFileOfNode(blame)) && flag !== null) {
    lowerer.unsupported(
      "SC1090",
      blame,
      `extending a class whose constructor can return a primitive ('super()' raises the TypeError Node raises for a derived constructor's non-object result)`,
    );
    return call;
  }
  const rebinds = slot !== null && rebind !== null;
  const unboundFeature = `extending a class whose constructor can return an existing instance from a function-local class ('super()' would rebind 'this' to the instance '${display}' returns)`;
  if (slot !== null && !rebinds && !isJsSourceFile(ts.getSourceFileOfNode(blame))) {
    lowerer.unsupported("SC1090", blame, unboundFeature);
    return call;
  }
  const loc = locOf(blame);
  const type = instanceType(base);
  const subType = instanceType(sub);
  const answerType = rebinds ? lowerer.withUndefinedArm(subType) : VOID;
  const name = `%${sub.def.name}.%superResult`;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const instance = { id: "instance.0", name: "instance", type, mutable: false };
    const returned = {
      id: "returned.0",
      name: "returned",
      type: slot?.type ?? type,
      mutable: false,
    };
    const existing = { id: "existing.0", name: "existing", type, mutable: false };
    const body: IrStmt[] = [];
    if (slot !== null) {
      const feature = rebinds
        ? `constructing '${subDisplay}' when the constructor of '${display}' returns an existing instance that is not a '${subDisplay}' ('super()' rebinds 'this' to that instance, which must already be an instance of the class being constructed: create it as that class or a class below it)`
        : unboundFeature;
      const diag = unsupportedDiag("SC1090", loc, feature);
      lowerer.runtimeFences.push(diag);
      const line =
        ts.getLineAndCharacterOfPosition(ts.getSourceFileOfNode(blame), loc.start).line + 1;
      body.push(
        { kind: "varDecl", localId: returned.id, init: varRef(slot.id, slot.type, loc), loc },
        { kind: "assign", localId: slot.id, value: lowerer.wrappedUndefined(slot.type, loc)!, loc },
        {
          kind: "varDecl",
          localId: existing.id,
          init: {
            kind: "orDefault",
            left: varRef(returned.id, slot.type, loc),
            right: varRef(instance.id, type, loc),
            type,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "!==",
            left: varRef(existing.id, type, loc),
            right: varRef(instance.id, type, loc),
            type: BOOL,
            loc,
          },
          then: [
            ...(rebinds
              ? [
                  {
                    kind: "if" as const,
                    cond: {
                      kind: "instanceOf" as const,
                      value: varRef(existing.id, type, loc),
                      className: sub.def.name,
                      type: BOOL,
                      loc,
                    },
                    then: [
                      {
                        kind: "return" as const,
                        value: lowerer.coerceToExpected(
                          {
                            kind: "downcast",
                            value: varRef(existing.id, type, loc),
                            type: subType,
                            loc,
                          },
                          answerType,
                        ),
                        loc,
                      },
                    ],
                    else_: null,
                    loc,
                  },
                ]
              : []),
            {
              kind: "runtimeFence",
              code: diag.code,
              message: `${diag.message} [${diag.code} at ${loc.file}:${line}]`,
              loc,
            },
          ],
          else_: null,
          loc,
        },
      );
    }
    // An object of another kind the base returned: Node rebinds the
    // subclass's `this` to it, which has no representation.
    if (foreign !== null)
      body.push(
        foreignResultRefusal(
          lowerer,
          base,
          foreign,
          `extending a class whose constructor returns an object of another kind ('super()' would rebind 'this' to the object '${display}' returns)`,
        ),
      );
    // The TypeError a primitive return in the base recorded: [[Construct]]
    // raises it here, at the `super()` call, so the subclass's own body
    // sees (and may catch) it.
    if (flag !== null) {
      body.push({
        kind: "if",
        cond: varRef(flag.id, BOOL, loc),
        then: throwPendingPrimitiveReturn(flag, loc),
        else_: null,
        loc,
      });
    }
    body.push({
      kind: "return",
      value: rebinds ? lowerer.wrappedUndefined(answerType, loc)! : null,
      loc,
    });
    lowerer.liftedFns.push({
      name,
      params: [{ localId: instance.id, name: instance.name, type }],
      returnType: answerType,
      locals: slot === null ? [instance] : [instance, returned, existing],
      body,
      loc,
    });
  }
  const answer: IrExpr = { kind: "call", callee: name, args: [self], type: answerType, loc };
  // The base's slot is cleared before the call, so the helper reads only
  // what this call's constructor published (beforeConstruction).
  const clear: IrStmt[] =
    slot === null
      ? []
      : [
          {
            kind: "assign",
            localId: slot.id,
            value: lowerer.wrappedUndefined(slot.type, loc)!,
            loc,
          },
        ];
  if (!rebinds)
    return { kind: "block", body: [...clear, call, { kind: "exprStmt", expr: answer, loc }], loc };
  // `this` takes the instance the helper answers, and keeps itself when it
  // answers undefined.
  return {
    kind: "block",
    body: [
      ...clear,
      call,
      {
        kind: "assign",
        localId: rebind!.id,
        value: {
          kind: "orDefault",
          left: answer,
          right: varRef(rebind!.id, subType, loc),
          type: subType,
          loc,
        },
        loc,
      },
    ],
    loc,
  };
}

/** The class's result slot that its constructor clears on entry, or null.
 * The construction site clears the slot before the arguments evaluate; a
 * construction nested in those arguments that is abandoned after publishing
 * its instance (a `finally` that throws after the return) would otherwise
 * leave that instance for this construction's read. Cheap for classes
 * without a result slot: only a class whose base can answer an existing
 * instance, or whose own constructor returns a value, computes the plan. */
export function constructorEntrySlot(lowerer: Lowerer, info: ClassInfo): IrGlobal | null {
  if (info.localClass !== undefined || info.decl === null) return null;
  const rebinding = rebindingBase(lowerer, info);
  const ctor = info.ctor;
  if (rebinding === null && (ctor?.body === undefined || ownValueReturns(ctor).length === 0))
    return null;
  return constructorReturnPlan(lowerer, info)?.slot ?? null;
}

/** The statement a constructor whose `this` may have been rebound
 * (superIntoResultSlot) runs where it finishes: the instance it ends with
 * goes to the class's result slot, where the construction (constructedValue)
 * and a subclass's `super()` read it. Every completion publishes, not only
 * a rebound one: a construction that ran inside this constructor's own
 * evaluation may have been abandoned after publishing (a `finally` that
 * throws after its return), and the read that follows this constructor
 * must find this constructor's instance, not that abandoned one. */
export function publishConstructorResult(
  lowerer: Lowerer,
  info: ClassInfo,
  self: IrLocal,
  loc: SrcLoc,
): IrStmt {
  const slot = constructorReturnPlan(lowerer, info)!.slot!;
  const type = instanceType(info);
  return {
    kind: "assign",
    localId: slot.id,
    value: lowerer.coerceToExpected(varRef(self.id, type, loc), slot.type),
    loc,
  };
}
