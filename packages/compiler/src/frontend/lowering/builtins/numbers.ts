import * as ts from "../../ts7/adapter.js";
import { type Lowerer, own } from "../lowerer.js";
import { lowerCheckedPredicateValue } from "../lower-builtin-values.js";
import { isJsSourceFile, locOf } from "../../program.js";
import {
  BOOL,
  F64,
  STRING,
  type IrExpr,
  type IrLibFn,
  type IrStmt,
  type SrcLoc,
} from "../../../ir/ir.js";
import { boolLit, varRef } from "../../../ir/build.js";
import { lowerBuiltinValuePreservingUndefined, lowerOptionalNumberPredicate } from "./arguments.js";
import { tryLowerExpression } from "../expressions/try-lower-expression.js";
import { numberOperand } from "../lower-exprs.js";
import { lowerStaticNumberGlobal } from "../lower-calls.js";
import { isUnitType, type IrType } from "../../../ir/ir.js";

/** A string, or a union of a string with undefined/null (the optional
 * forms the static parsers accept). */
function isStringLike(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "string") return true;
  if (type.kind !== "union") return false;
  const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
  return (
    arms.some((a) => a.kind === "string") && arms.every((a) => a.kind === "string" || isUnitType(a))
  );
}

/** Types whose values are never a JavaScript number: the primitives other
 * than number, and the native containers and objects. A union is one when
 * every arm is. Anything a number could hide behind (an untyped value, an
 * opaque runtime handle) is not. */
function neverNumber(lowerer: Lowerer, type: IrType): boolean {
  switch (type.kind) {
    case "string":
    case "bool":
    case "bigint":
    case "symbol":
    case "undefinedT":
    case "nullT":
    case "void":
    case "array":
    case "map":
    case "set":
    case "regex":
    case "date":
    case "record":
    case "func":
      return true;
    case "union":
      return (lowerer.unions.get(type.unionId)?.arms ?? [type]).every(
        (arm) => arm !== type && neverNumber(lowerer, arm),
      );
    default:
      return false;
  }
}

/** The lowered Number statics, by member name. The predicate quartet has
 * static C implementations (JS-exact: the ES2015 statics never coerce, so
 * only f64-typed arguments route through; an argument of any other type
 * evaluates and the predicate answers false). */
const NUMBER_STATIC_PREDICATES: Record<string, IrLibFn | undefined> = {
  isFinite: "number.isFinite",
  isNaN: "number.isNaN",
  isInteger: "number.isInteger",
  isSafeInteger: "number.isSafeInteger",
};

/** The Number constants, baked as literals — non-finite ones included
 * (numLits carry NaN and the infinities; the backend preserves them). */
const NUMBER_CONSTANTS: Record<string, number | undefined> = {
  MAX_SAFE_INTEGER: 9007199254740991,
  MIN_SAFE_INTEGER: -9007199254740991,
  EPSILON: 2.220446049250313e-16,
  MAX_VALUE: 1.7976931348623157e308,
  MIN_VALUE: 5e-324,
  NaN: NaN,
  POSITIVE_INFINITY: Infinity,
  NEGATIVE_INFINITY: -Infinity,
};

export function lowerNumberStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken) return null;
  const member = lowerer.stdlibGlobalMember(access, "Number");
  if (member === null) return null;
  const loc = locOf(call);
  const fn = own(NUMBER_STATIC_PREDICATES, member);
  if (fn !== undefined) {
    if (call.arguments.nodes.length !== 1) {
      lowerer.noLowering(`Number.${member} with ${call.arguments.nodes.length} arguments`, call);
    }
    const argNode = call.arguments.nodes[0]!;
    const arg = lowerBuiltinValuePreservingUndefined(lowerer, argNode);

    const optional = lowerOptionalNumberPredicate(lowerer, arg, fn, loc);
    if (optional) return optional;
    if (neverNumber(lowerer, arg.type)) {
      // The statics never coerce: a value that is not a number answers
      // false, after the argument has evaluated. Generic JavaScript reaches
      // this form (`IsNumber(value)` instantiated for a string).
      // A literal has nothing to evaluate.
      if (arg.kind === "unitLit" || arg.kind === "strLit" || arg.kind === "boolLit")
        return boolLit(false, loc);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: arg, loc: locOf(argNode) }],
        result: boolLit(false, loc),
        type: BOOL,
        loc,
      };
    }
    if (arg.type.kind !== "f64") {
      lowerer.noLowering(
        `Number.${member} of '${lowerer.fmt(arg.type)}' values`,
        argNode,
        "the Number statics never coerce — narrow the value to a number first",
      );
    }
    return { kind: "libCall", fn, args: [arg], type: BOOL, loc };
  }
  if (member === "parseFloat" || member === "parseInt") {
    const count = call.arguments.nodes.length;
    if (count < 1 || count > (member === "parseFloat" ? 1 : 2)) {
      lowerer.noLowering(`Number.${member} with ${count} argument${count === 1 ? "" : "s"}`, call);
    }
    // Number.parseFloat/Number.parseInt ARE the global parsers: over a
    // string argument they lower to the same static parse (parseInt with
    // its radix, or radix 0 when it is missing); only the coercing argument
    // shapes are refused.
    const probed = tryLowerExpression(lowerer, call.arguments.nodes[0]!);
    if (probed !== null && isStringLike(lowerer, probed.type)) {
      const parsed = lowerStaticNumberGlobal(lowerer, member, call, call.arguments.nodes, loc);
      if (parsed !== null) return parsed;
    }
    // A checked-dynamic argument (`Number.parseInt(env.FORCE_COLOR, 10)`
    // over a JavaScript dictionary read): the parsers' own ToString,
    // exactly the global parseFloat's dyn form.
    if (probed?.type.kind === "dyn") {
      const text = (value: IrExpr): IrExpr => ({
        kind: "libCall",
        fn: "dyn.toStringCoerce",
        args: [value],
        type: STRING,
        loc,
      });
      if (member === "parseFloat")
        return { kind: "libCall", fn: "num.parseFloat", args: [text(probed)], type: F64, loc };
      const radixNode = call.arguments.nodes[1];
      if (radixNode === undefined)
        return {
          kind: "libCall",
          fn: "num.parseInt",
          args: [text(probed), { kind: "numLit", value: 0, type: F64, loc }],
          type: F64,
          loc,
        };
      // parseInt converts the text with ToString and then the radix with
      // ToNumber (the runtime's parse applies ToInt32 to that number), but
      // Node evaluates BOTH arguments before either conversion: the radix
      // expression's side effects run before the text's ToString, whose
      // valueOf/toString hooks run program code. The radix converts with the
      // same ToNumber a number argument takes, so a radix the call site did
      // not pin down to a number (a dynamic value, a string, a boolean, a
      // union) coerces as it does in Node instead of being refused.
      const radix = numberOperand(lowerer, radixNode);
      const toRadix = (value: IrExpr): IrExpr => radix.convert?.(value) ?? value;
      // A literal rewrites to the same value however long the parse waits, so
      // it needs no staging and the arguments keep the IR they always had.
      if (
        radix.value.kind === "numLit" ||
        radix.value.kind === "strLit" ||
        radix.value.kind === "boolLit" ||
        radix.value.kind === "unitLit"
      )
        return {
          kind: "libCall",
          fn: "num.parseInt",
          args: [text(probed), toRadix(radix.value)],
          type: F64,
          loc,
        };
      // Both arguments evaluate left to right into hidden locals, then the
      // parser converts them in its own order.
      const textSlot = lowerer.declareHiddenLocal("%parseIntText", probed.type);
      const radixSlot = lowerer.declareHiddenLocal("%parseIntRadix", radix.value.type);
      const stmts: IrStmt[] = [
        {
          kind: "varDecl",
          localId: textSlot.id,
          init: probed,
          loc: locOf(call.arguments.nodes[0]!),
        },
        { kind: "varDecl", localId: radixSlot.id, init: radix.value, loc: locOf(radixNode) },
      ];
      return {
        kind: "seqExpr",
        stmts,
        result: {
          kind: "libCall",
          fn: "num.parseInt",
          args: [
            text(varRef(textSlot.id, textSlot.type, loc)),
            toRadix(varRef(radixSlot.id, radixSlot.type, loc)),
          ],
          type: F64,
          loc,
        },
        type: F64,
        loc,
      };
    }
    // JavaScript whose argument does not lower on its own (zod's
    // `Number.parseInt(val.toFixed(n).replace(".", ""))` over an untyped
    // parameter): the global parser's own JavaScript forms.
    if (probed === null && member === "parseInt" && isJsSourceFile(ts.getSourceFileOfNode(call))) {
      const parsed = lowerStaticNumberGlobal(lowerer, member, call, call.arguments.nodes, loc);
      if (parsed !== null) return parsed;
    }
    const argText =
      probed !== null
        ? lowerer.fmt(probed.type)
        : lowerer.checker.typeToString(lowerer.checker.getTypeAtLocation(call.arguments.nodes[0]!));
    lowerer.refuseUnsupportedApi(
      `'Number.${member}' with a '${argText}' argument`,
      call,
      "only a string argument compiles statically: convert the argument explicitly first (for example String(x), or narrow the union)",
    );
  }
  return null; // other Number statics land on the member fence
}

/** `Number.isFinite`, `Number.isNaN`, `Number.isInteger` or
 * `Number.isSafeInteger` as a function value; null for other members. */
export function numberPredicateValue(lowerer: Lowerer, member: string, loc: SrcLoc): IrExpr | null {
  const predicate = own(NUMBER_STATIC_PREDICATES, member);
  return predicate
    ? lowerCheckedPredicateValue(lowerer, `Number.${member}`, "number", loc, predicate)
    : null;
}

/** Property READS on THE `Number` global: the finite constants bake as
 * number literals. NaN/POSITIVE_INFINITY/NEGATIVE_INFINITY and method
 * members as values fall through to the member fence. Null for
 * non-Number receivers. */
export function lowerNumberStaticProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  const member = lowerer.stdlibGlobalMember(expr, "Number");
  if (member === null) return null;
  const predicate = numberPredicateValue(lowerer, member, locOf(expr));
  if (predicate) return predicate;
  const value = own(NUMBER_CONSTANTS, member);
  if (value === undefined) return null;
  return { kind: "numLit", value, type: F64, loc: locOf(expr) };
}

/** The Event phase constants (Event.NONE ... Event.BUBBLING_PHASE),
 * which CustomEvent inherits through its constructor. */
const EVENT_PHASES: Record<string, number | undefined> = {
  NONE: 0,
  CAPTURING_PHASE: 1,
  AT_TARGET: 2,
  BUBBLING_PHASE: 3,
};

export function lowerEventStaticProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  const member =
    lowerer.stdlibGlobalMember(expr, "Event") ?? lowerer.stdlibGlobalMember(expr, "CustomEvent");
  if (member === null) return null;
  const value = own(EVENT_PHASES, member);
  if (value === undefined) return null;
  return { kind: "numLit", value, type: F64, loc: locOf(expr) };
}

/** The DOMException legacy code constants (DOMException.INDEX_SIZE_ERR ...
 * DATA_CLONE_ERR), the numbers `domException.code` answers for the matching
 * name; the constructor and its prototype both carry them in Node. */
const DOM_EXCEPTION_CODES: Record<string, number | undefined> = {
  INDEX_SIZE_ERR: 1,
  DOMSTRING_SIZE_ERR: 2,
  HIERARCHY_REQUEST_ERR: 3,
  WRONG_DOCUMENT_ERR: 4,
  INVALID_CHARACTER_ERR: 5,
  NO_DATA_ALLOWED_ERR: 6,
  NO_MODIFICATION_ALLOWED_ERR: 7,
  NOT_FOUND_ERR: 8,
  NOT_SUPPORTED_ERR: 9,
  INUSE_ATTRIBUTE_ERR: 10,
  INVALID_STATE_ERR: 11,
  SYNTAX_ERR: 12,
  INVALID_MODIFICATION_ERR: 13,
  NAMESPACE_ERR: 14,
  INVALID_ACCESS_ERR: 15,
  VALIDATION_ERR: 16,
  TYPE_MISMATCH_ERR: 17,
  SECURITY_ERR: 18,
  NETWORK_ERR: 19,
  ABORT_ERR: 20,
  URL_MISMATCH_ERR: 21,
  QUOTA_EXCEEDED_ERR: 22,
  TIMEOUT_ERR: 23,
  INVALID_NODE_TYPE_ERR: 24,
  DATA_CLONE_ERR: 25,
};

export function lowerDOMExceptionStaticProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  const member = lowerer.stdlibGlobalMember(expr, "DOMException");
  if (process.env.SCRIPTC_DBG_DOMEX) console.error("[dbg domex]", expr.getText(), member);
  if (member === null) return null;
  const value = own(DOM_EXCEPTION_CODES, member);
  if (value === undefined) return null;
  return { kind: "numLit", value, type: F64, loc: locOf(expr) };
}
