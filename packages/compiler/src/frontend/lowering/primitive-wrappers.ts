/* Primitive wrapper objects (`new String(s)`, `new Number(n)`, `new
 * Boolean(b)`, `Object(primitive)`) in JavaScript sources. A wrapper is an
 * ordinary dynamic object (scr_js_wrapper.c): its prototype is the
 * wrapper unit's String/Number/Boolean prototype object, whose valueOf,
 * toString and methods read the [[PrimitiveValue]] slot, and a String
 * wrapper owns its index properties and `length`. Every generic dynamic
 * operation (ToPrimitive, property reads, method calls, key listing,
 * identity, typeof) already handles that shape; this module builds the
 * values and routes the few consumers that must see the slot itself. */
import * as ts from "../ts7/adapter.js";
import {
  BOOL,
  DYN,
  F64,
  STRING,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type SrcLoc,
} from "../../ir/ir.js";
import type { IrLibFn } from "../../ir/builtin-signatures.js";
import { transformStmtList } from "../../ir/traverse.js";
import { isJsSourceFile, locOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";
import type { FunctionCensus } from "./function-census.js";
import { primitiveCtorClosure } from "./lower-exprs.js";
import { symbolCtorValue } from "./global-function-values.js";
import { dynUndefinedExpr } from "../../ir/build.js";

export type WrapperKind = "String" | "Number" | "Boolean" | "BigInt" | "Symbol";

const ALL_WRAPPER_KINDS: readonly WrapperKind[] = [
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Symbol",
];

/** The runtime's kind numbers (scr_js_wrapper.c SCR_JS_WRAPPER_*). */
export const WRAPPER_KIND_NUMBER: Record<WrapperKind, number> = {
  String: 0,
  Number: 1,
  Boolean: 2,
  BigInt: 3,
  Symbol: 4,
};

/** The wrapper kinds a value of this type can be boxed into: ToObject of a
 * primitive keeps its kind, and a value the checker does not narrow may be
 * any primitive. An object is not a wrapper site at all. */
function wrapperKindsOfValue(lowerer: Lowerer, node: ts.Expression): readonly WrapperKind[] {
  const flags = lowerer.typeOf(node).flags;
  const kinds: WrapperKind[] = [];
  if (flags & ts.TypeFlags.StringLike) kinds.push("String");
  if (flags & ts.TypeFlags.NumberLike) kinds.push("Number");
  if (flags & ts.TypeFlags.BooleanLike) kinds.push("Boolean");
  if (flags & ts.TypeFlags.BigIntLike) kinds.push("BigInt");
  if (flags & ts.TypeFlags.ESSymbolLike) kinds.push("Symbol");
  if (kinds.length > 0) return kinds;
  const open =
    ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Union | ts.TypeFlags.TypeParameter;
  return flags & open ? ALL_WRAPPER_KINDS : [];
}

/** Whether any compiled source creates a primitive wrapper: a `new` of the
 * stdlib String, Number or Boolean constructor (with or without an
 * argument, since `new String()` boxes ""), a call of the stdlib Object with
 * a primitive or unchecked argument, or a prototype read of one
 * (`Object.getPrototypeOf`). `new Object()` without one is a fresh plain
 * object, so it is not a wrapper. Empty until a program has one, where no
 * value is a wrapper: the boxed interface types keep their primitive
 * mapping and every fold that relies on it stays. The kinds ride along,
 * cached, for the constructors the program installs. */
export function programCreatesWrappers(lowerer: Lowerer): boolean {
  if (lowerer.wrapperKinds !== undefined) return lowerer.wrapperKinds.length > 0;
  const kinds = new Set<WrapperKind>();
  for (const sf of lowerer.program.getSourceFiles()) {
    if (sf.isDeclarationFile || !isJsSourceFile(sf)) continue;
    const text = sf.text;
    if (
      !text.includes("String") &&
      !text.includes("Number") &&
      !text.includes("Boolean") &&
      !text.includes("Object") &&
      !text.includes("Reflect")
    )
      continue;
    const visit = (node: ts.Node): void => {
      const boxed = node as ts.NewExpression | ts.CallExpression;
      if (
        (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
        ts.isIdentifier(node.expression)
      ) {
        const name = node.expression.text;
        // A `new` of a boxed constructor is a wrapper even without an
        // argument; Object is a wrapper site only when it converts a value.
        const wrapperNew =
          ts.isNewExpression(node) &&
          (name === "String" || name === "Number" || name === "Boolean");
        const toObject = name === "Object" && (node.arguments?.nodes.length ?? 0) > 0;
        if ((wrapperNew || toObject) && lowerer.isStdlibGlobal(node.expression, name)) {
          if (wrapperNew) kinds.add(name as WrapperKind);
          else
            for (const kind of wrapperKindsOfValue(lowerer, boxed.arguments!.nodes[0]!))
              kinds.add(kind);
        }
      } else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        (lowerer.stdlibGlobalMember(node.expression, "Object") === "getPrototypeOf" ||
          lowerer.stdlibGlobalMember(node.expression, "Reflect") === "getPrototypeOf")
      ) {
        const argument = node.arguments.nodes[0];
        if (argument !== undefined)
          for (const kind of wrapperKindsOfValue(lowerer, argument)) kinds.add(kind);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  lowerer.wrapperKinds = ALL_WRAPPER_KINDS.filter((kind) => kinds.has(kind));
  return lowerer.wrapperKinds.length > 0;
}

/** The wrapper kinds the program installs constructors for. */
export function programWrapperKinds(lowerer: Lowerer): readonly WrapperKind[] {
  programCreatesWrappers(lowerer);
  return lowerer.wrapperKinds ?? [];
}

/** `new String(x)` / `new Number(x)` / `new Boolean(x)` in a JavaScript
 * source: the wrapper over ToString/ToNumber/ToBoolean of the argument
 * (the runtime converts, with the object hooks), or over "", 0, false
 * without one. Null outside JavaScript sources and for other callees. */
export function lowerWrapperNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  if (!ts.isIdentifier(expr.expression)) return null;
  const kind = expr.expression.text;
  if (kind !== "String" && kind !== "Number" && kind !== "Boolean") return null;
  if (!lowerer.isStdlibGlobal(expr.expression, kind)) return null;
  const args = expr.arguments?.nodes ?? [];
  if (args.some(ts.isSpreadElement)) return null;
  const loc = locOf(expr);
  // Arguments past the first are evaluated and ignored.
  const value: IrExpr =
    args.length > 0
      ? lowerer.lowerExprExpecting(args[0]!, DYN)
      : lowerer.coerceToExpected(
          kind === "String"
            ? { kind: "strLit", value: "", type: STRING, loc }
            : kind === "Number"
              ? { kind: "numLit", value: 0, type: F64, loc }
              : { kind: "boolLit", value: false, type: BOOL, loc },
          DYN,
        );
  const rest = args.slice(1).map((arg) => ({
    kind: "exprStmt" as const,
    expr: lowerer.lowerExpr(arg),
    loc: locOf(arg),
  }));
  const created: IrExpr = {
    kind: "libCall",
    fn: "wrapper.new",
    args: [
      { kind: "numLit", value: WRAPPER_KIND_NUMBER[kind], type: F64, loc },
      value,
      wrapperConstructor(lowerer, kind, loc),
    ],
    type: DYN,
    loc,
  };
  if (rest.length === 0) return created;
  const local = lowerer.declareHiddenLocal("%wrapperArg", DYN);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }, ...rest],
    result: {
      ...created,
      args: [
        created.args[0]!,
        { kind: "varRef", localId: local.id, type: DYN, loc },
        ...created.args.slice(2),
      ],
    },
    type: DYN,
    loc,
  };
}

export const STATIC_WRAPPER_KIND: Readonly<Record<string, WrapperKind>> = {
  string: "String",
  f64: "Number",
  bool: "Boolean",
  bigint: "BigInt",
  symbol: "Symbol",
};

/** The program's own constructor for one wrapper kind, for the prototypes'
 * `constructor` property (the interned closures `x === String` compares). */
function wrapperConstructor(lowerer: Lowerer, kind: WrapperKind, loc: SrcLoc): IrExpr {
  return kind === "Symbol"
    ? lowerer.coerceToExpected(symbolCtorValue(lowerer, loc), DYN)
    : lowerer.coerceToExpected(primitiveCtorClosure(lowerer, kind, loc), DYN);
}

/** The statements that install the program's own constructors when a module
 * body starts, so a prototype built in a receiving thread carries the value
 * the program compares against. */
export function wrapperConstructorInstalls(lowerer: Lowerer, loc: SrcLoc): IrStmt[] {
  return programWrapperKinds(lowerer).map((kind) => ({
    kind: "exprStmt" as const,
    expr: {
      kind: "libCall" as const,
      fn: "wrapper.installConstructors" as const,
      args: [
        { kind: "numLit" as const, value: WRAPPER_KIND_NUMBER[kind], type: F64, loc },
        wrapperConstructor(lowerer, kind, loc),
      ],
      type: { kind: "void" as const },
      loc,
    },
    loc,
  }));
}

/** Consumers that walk a dynamic value's whole graph and must see the
 * [[PrimitiveValue]] slot (JSON's unwrapping, util.inspect's `[String:
 * 'x']`, structuredClone's wrapper clone, deep equality's primitive
 * compare). Until they know the slot, a wrapper reaching one refuses: each
 * dynamic argument passes through wrapper.guard, which throws the
 * not-supported Error when the value's own data graph holds a wrapper. */
export const GUARDED_CONSUMERS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "json.stringifyValue",
  "json.stringifyReplacer",
  "util.isDeepStrictEqual",
  "assert.looseDeepDyn",
  "assert.partialDeepDyn",
  "console.dirDyn",
  "console.dirHidden",
  "insp.format",
  "insp.formatPrimitives",
  "insp.formatList",
  "insp.formatWithOptions",
  "insp.inspect",
  "insp.inspectValue",
  "insp.inspectDir",
  "insp.dynS",
  "insp.dynFormatS",
]);

/** The library entry points that routeWrapperConsumers retargets besides
 * GUARDED_CONSUMERS. */
const ROUTED_ENTRY_POINTS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "dyn.objectTag",
  "util.typeIs",
]);

/** The intrinsics whose dynamic arguments routeWrapperConsumers guards. */
const GUARDED_INTRINSICS: readonly string[] = ["console.log", "console.error", "console.trace"];

/** util.types brands that read the [[PrimitiveValue]] slot. */
const WRAPPER_TYPE_PROBES: ReadonlySet<string> = new Set([
  "isStringObject",
  "isNumberObject",
  "isBooleanObject",
  "isBigIntObject",
  "isSymbolObject",
  "isBoxedPrimitive",
]);

/** The consumer as the refusal names it. */
export function consumerName(fn: string): string {
  if (fn.startsWith("json.")) return "JSON.stringify";
  if (fn === "dyn.structuredClone") return "structuredClone";
  if (fn === "util.isDeepStrictEqual") return "util.isDeepStrictEqual";
  if (fn.startsWith("assert.")) return "assert's deep equality";
  return "console.log/util.inspect";
}

function guarded(arg: IrExpr, fn: string): IrExpr {
  const consumer = consumerName(fn);
  if (arg.type.kind !== "dyn" && !(arg.type.kind === "array" && arg.type.elem.kind === "dyn"))
    return arg;
  return {
    kind: "libCall",
    fn: arg.type.kind === "dyn" ? "wrapper.guard" : "wrapper.guardList",
    args: [arg, { kind: "strLit", value: consumer, type: STRING, loc: arg.loc }],
    type: arg.type,
    loc: arg.loc,
  };
}

/** In a program that creates wrappers, route the consumers that read
 * internal slots: Object.prototype.toString's tag and the util.types
 * brands answer from the slot (wrapper.objectTag, wrapper.typeIs), and the
 * graph-walking consumers above guard their dynamic arguments. Programs
 * without a wrapper site keep every node unchanged. */
export function routeWrapperConsumers(
  lowerer: Lowerer,
  functions: IrFunction[],
  census: FunctionCensus,
): void {
  if (!(lowerer.createsWrappers ??= programCreatesWrappers(lowerer))) return;
  const transform = {
    expr: (expr: IrExpr): IrExpr => {
      if (expr.kind === "libCall") {
        if (expr.fn === "dyn.objectTag") return { ...expr, fn: "wrapper.objectTag" };
        if (
          expr.fn === "util.typeIs" &&
          expr.args[1]?.kind === "strLit" &&
          WRAPPER_TYPE_PROBES.has(expr.args[1].value)
        )
          return { ...expr, fn: "wrapper.typeIs" };
        if (GUARDED_CONSUMERS.has(expr.fn))
          return { ...expr, args: expr.args.map((arg) => guarded(arg, expr.fn)) };
      }
      if (expr.kind === "intrinsic" && GUARDED_INTRINSICS.includes(expr.name))
        return { ...expr, args: expr.args.map((arg) => guarded(arg, expr.name)) };
      return expr;
    },
    stmt: (stmt: IrStmt): IrStmt => stmt,
  };
  // The transform reaches only the entry points and intrinsics above.
  for (const fn of functions) {
    if (
      !census.hasAnyLibFn(fn, GUARDED_CONSUMERS) &&
      !census.hasAnyLibFn(fn, ROUTED_ENTRY_POINTS) &&
      !census.hasAnyIntrinsic(fn, GUARDED_INTRINSICS)
    )
      continue;
    fn.body = transformStmtList(fn.body, transform);
  }
}

/** `Object(x)` / `new Object(x)` over a checked-dynamic `x` in a program
 * that creates wrappers: ToObject (wrapper.toObject), a wrapper for a
 * primitive, the value itself for an object, a fresh object for null and
 * undefined. */
export function lowerWrapperToObject(
  lowerer: Lowerer,
  value: IrExpr,
  loc: SrcLoc,
  kind: WrapperKind | null,
): IrExpr {
  const ctors = ALL_WRAPPER_KINDS.map((name) =>
    kind === null || kind === name ? wrapperConstructor(lowerer, name, loc) : dynUndefinedExpr(loc),
  );
  return { kind: "libCall", fn: "wrapper.toObject", args: [value, ...ctors], type: DYN, loc };
}
