import { keyedHelperName } from "./stable-names.js";
import { InternalCompilerError } from "../../errors.js";
/* The node:assert lowering (a spoke module like lower-dgram.ts): the
 * callable module form (`assert(x)` through a default import or a CJS
 * require binding), ok, legacy equal/notEqual, the strict/deep equality
 * quartet, fail, throws,
 * and match/doesNotMatch — for BOTH the "assert" and "assert/strict"
 * modules ("assert/strict" additionally binds the loose NAMES to the
 * strict comparisons: equal IS strictEqual, exactly Node's aliasing).
 *
 * Failures throw Node's AssertionError (a runtime %Error whose name is
 * "AssertionError" and whose code slot is "ERR_ASSERTION"), so the
 * catch-side reads (`instanceof Error`, `.name`, `.message`, `.code`)
 * answer exactly like Node's. Generated messages are Node-exact for the
 * scalar comparisons (the runtime reproduces assertion_error.js's scalar
 * forms; scr_assert.c's design note lists the divergences); assert.ok's
 * source-text message bakes at compile time — the frontend HAS the source
 * where Node re-reads the file at runtime.
 *
 * Deep equality is honest, never approximate: deepStrictEqual over
 * composite values synthesizes a per-type structural comparison (Node's
 * strict rules — Object.is for numbers, per-element arrays, per-field
 * records, SameValueZero-keyed Maps/Sets with deep values), and any type
 * it cannot compare faithfully (class instances, typed arrays, index-
 * signature records, dyn/unknown) fences at the call site instead of
 * miscomparing. */
import * as ts from "../ts7/adapter.js";
import { resultIsDiscarded } from "./call-position.js";
import type { Lowerer } from "./lowerer.js";
import { jsFuncNameOf, own } from "./lowerer.js";
import { NARROW_FIRST } from "./surfaces.js";
import {
  inspectExpr,
  typeReachesCycle,
  typeReachesFunction,
  typeReachesItself,
} from "./lower-inspect.js";
import { abstractEqualityExpr, abstractEqualitySupported } from "./abstract-equality.js";
import { unitEffectStatements } from "./lower-exprs.js";
import {
  BOOL,
  CAUGHT,
  DYN,
  DYN_HANDLE_KINDS,
  F64,
  type IrExpr,
  type IrLibFn,
  type IrStmt,
  type IrType,
  REGEX,
  RUNTIME_ERROR_CLASSES,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  isDynTypedRefType,
  isUnitType,
  typeEquals,
  typeKey,
} from "../../ir/ir.js";
import { boolLit, countedFor, dynUndefinedExpr, numLit, strLit, varRef } from "../../ir/build.js";
import { everyExpr, everyStmt } from "../../ir/traverse.js";
import { checkedClassInstanceOf } from "./class-construction.js";
import { isJsSourceFile } from "../program.js";

/** node:assert/strict binds the loose NAMES to the strict comparisons —
 * Node's own aliasing (`strict.equal === assert.strictEqual`). */
const STRICT_ALIASES: Record<string, string | undefined> = {
  equal: "strictEqual",
  notEqual: "notStrictEqual",
  deepEqual: "deepStrictEqual",
  notDeepEqual: "notDeepStrictEqual",
};

/** The canonical member the two modules share ("assert/strict".equal →
 * strictEqual); "assert" members pass through unchanged. */
function canonicalAssertMember(module: string, member: string): string {
  if (module === "assert/strict") return own(STRICT_ALIASES, member) ?? member;
  return member;
}

/** The assert methods that are function values (scr_assert_method_value). */
const ASSERT_FUNCTION_VALUES: ReadonlySet<string> = new Set([
  "ok",
  "fail",
  "equal",
  "notEqual",
  "strictEqual",
  "notStrictEqual",
  "deepEqual",
  "notDeepEqual",
  "deepStrictEqual",
  "notDeepStrictEqual",
  "partialDeepStrictEqual",
  "ifError",
]);

const ASSERT_VALUE_MEMBERS: ReadonlySet<string> = new Set([
  ...ASSERT_FUNCTION_VALUES,
  "throws",
  "rejects",
  "match",
]);

/** The assert method a `const` binding holds (`const ok = assert.ok`,
 * `const eq = strictEqual`), or null. */
export function assertFunctionAliasOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): { module: string; member: string } | null {
  const decl = lowerer.checker.getSymbolAtLocation(ident)?.valueDeclaration;
  if (
    !decl ||
    !ts.isVariableDeclaration(decl) ||
    !ts.isIdentifier(decl.name) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    (decl.parent.flags & ts.NodeFlags.Const) === 0 ||
    !decl.initializer
  )
    return null;
  let init = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  const bi = ts.isPropertyAccessExpression(init)
    ? lowerer.builtinMemberOf(init)
    : ts.isIdentifier(init)
      ? lowerer.builtinImportOf(init)
      : null;
  if (!bi || (bi.module !== "assert" && bi.module !== "assert/strict")) return null;
  return ASSERT_FUNCTION_VALUES.has(canonicalAssertMember(bi.module, bi.member)) ? bi : null;
}

/** An assert method read as a value (`emitter.on("x", assert.fail)`,
 * `const eq = assert.strictEqual`): an untyped function that asserts as
 * the method does, the same value for every read. rejects answers through
 * its own entry point, whose unit is the checked-dynamic async one. Null for
 * other members. */
export function assertFunctionValue(
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (bi.module !== "assert" && bi.module !== "assert/strict") return null;
  const member = canonicalAssertMember(bi.module, bi.member);
  if (!ASSERT_VALUE_MEMBERS.has(member)) return null;
  if (member === "rejects")
    return { kind: "libCall", fn: "assert.rejectsValue", args: [], type: DYN, loc };
  return { kind: "libCall", fn: "assert.methodValue", args: [strLit(member, loc)], type: DYN, loc };
}

/* Node's AssertionError carries actual, expected and operator. Where the
 * verdict is computed in compiled code, the failure branch records them
 * (assert.record) before the throwing call, so a passing assertion boxes
 * nothing. Values without a checked-dynamic form record undefined, and so
 * do values whose type can be cyclic (the checked-dynamic form is a deep
 * copy, which a cyclic value does not have) or can hold functions (their
 * boxes carry no source names, which the failure message prints). */

/** A value as the dyn the record carries. */
function recordedValue(lowerer: Lowerer, value: IrExpr | null, loc: SrcLoc): IrExpr {
  if (value === null) return dynUndefinedExpr(loc);
  if (value.type.kind === "dyn") return value;
  if (
    value.kind === "unitLit" ||
    (lowerer.dynConvertible(value.type) &&
      !typeReachesCycle(lowerer, value.type) &&
      !typeReachesFunction(lowerer, value.type))
  ) {
    return { kind: "dynFrom", value, type: DYN, loc };
  }
  // The value has no checked-dynamic form, but its expression still runs:
  // Node evaluates the argument, so its side effects and its thrown errors
  // happen before the assertion.
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: value, loc }],
    result: dynUndefinedExpr(loc),
    type: DYN,
    loc,
  };
}

/** The failure record a lowering emitted. */
function isFailureRecord(stmt: IrStmt): boolean {
  if (stmt.kind !== "if" || stmt.else_ !== null || stmt.then.length !== 1) return false;
  const only = stmt.then[0]!;
  return (
    only.kind === "exprStmt" && only.expr.kind === "libCall" && only.expr.fn === "assert.record"
  );
}

/** `if (failing) assert.record(actual, expected, operator)`. */
function recordOnFailure(
  lowerer: Lowerer,
  failing: IrExpr,
  actual: IrExpr | null,
  expected: IrExpr | null,
  operator: string,
  loc: SrcLoc,
): IrStmt {
  return {
    kind: "if",
    cond: failing,
    then: [
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "assert.record",
          args: [
            recordedValue(lowerer, actual, loc),
            recordedValue(lowerer, expected, loc),
            strLit(operator, loc),
          ],
          type: VOID,
          loc,
        },
        loc,
      },
    ],
    else_: null,
    loc,
  };
}

/** A value held in a hidden local, so the verdict and the record read it once. */
function stableValue(
  lowerer: Lowerer,
  stmts: IrStmt[],
  value: IrExpr,
  name: string,
  loc: SrcLoc,
): IrExpr {
  if (
    value.kind === "varRef" ||
    value.kind === "unitLit" ||
    value.kind === "boolLit" ||
    value.kind === "numLit" ||
    value.kind === "strLit"
  )
    return value;
  const local = lowerer.declareHiddenLocal(name, value.type);
  stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
  return varRef(local.id, value.type, loc);
}

function notExpr(value: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "unary", op: "!", operand: value, type: BOOL, loc };
}

/** A unit-typed operand has no runtime value for the comparison to read,
 * but Node still evaluates the argument: a call whose result is void, a
 * `void` operator, or a comma expression can all carry effects. The
 * expression's effects run here, as their own statements, so they happen
 * once, in argument order, on the passing path too. */
function evaluateUnitOperand(stmts: IrStmt[], value: IrExpr): void {
  stmts.push(...unitEffectStatements(value));
}

/** The fresh unit value a comparison reads in place of a unit- or
 * void-typed operand once evaluateUnitOperand ran its expression. */
function unitOperandValue(type: IrType, loc: SrcLoc): IrExpr {
  return {
    kind: "unitLit",
    unit: type.kind === "nullT" ? "null" : "undefined",
    type: type.kind === "nullT" ? type : UNDEFINED_T,
    loc,
  };
}

/** A null, undefined or void value: an operand a comparison reaches no
 * runtime value through, though Node still evaluates its expression. */
function isUnitOperandType(t: IrType): boolean {
  return isUnitType(t) || t.kind === "void";
}

/** The checked-dynamic null or undefined a unit type crosses as. */
function unitDynOf(type: IrType, loc: SrcLoc): IrExpr {
  return { kind: "dynFrom", value: unitOperandValue(type, loc), type: DYN, loc };
}

/** A unit operand as the checked-dynamic value a runtime comparison reads:
 * its expression runs at the argument's own position, and the boxed value
 * is a fresh null or undefined. */
function boxUnitOperand(value: IrExpr): IrExpr {
  const boxed = unitDynOf(value.type, value.loc);
  const stmts = unitEffectStatements(value);
  return stmts.length === 0
    ? boxed
    : { kind: "seqExpr", stmts, result: boxed, type: DYN, loc: value.loc };
}

/** `stmts` ahead of `result`, or `result` alone when nothing was
 * stabilized. */
function sequenced(stmts: IrStmt[], result: IrExpr, loc: SrcLoc): IrExpr {
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: result.type, loc };
}

/** An operand held for a checked-dynamic copy made later: its expression
 * runs here, in argument order, and a reference-valued operand stays a
 * reference, so an argument that mutates it is visible afterwards, as it is
 * in Node. */
function holdOperand(
  lowerer: Lowerer,
  stmts: IrStmt[],
  value: IrExpr,
  name: string,
  loc: SrcLoc,
): IrExpr {
  if (isUnitOperandType(value.type)) {
    evaluateUnitOperand(stmts, value);
    return unitOperandValue(value.type, loc);
  }
  const local = lowerer.declareHiddenLocal(name, value.type);
  stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
  return varRef(local.id, value.type, loc);
}

/** The statements a lowering performs after the message: Node evaluates
 * every argument, the message included, before it builds the error, so the
 * checked-dynamic copies of the operands are made there. Without a value
 * message they are the lowering's own statements. */
function afterMessage(stmts: IrStmt[], stmt: IrStmt): void {
  (valueMessage?.after ?? stmts).push(stmt);
}

/** Whether a message argument can run code when it is evaluated: anything
 * but an absent message, `undefined`, or a string or template literal
 * without substitutions. */
function messageMayRunCode(node: ts.Expression | undefined): boolean {
  if (node === undefined) return false;
  if (ts.isIdentifier(node) && node.text === "undefined") return false;
  return !ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node);
}

/** A typed deep comparison's verdict, computed after a registered
 * (non-string) message ran: Node evaluates every argument before it
 * compares, so a message that mutates an operand changes the verdict. The
 * operands are held locals by then, so only the comparison moves. Without a
 * registered message the message already ran ahead of the call. */
function verdictAfterMessage(lowerer: Lowerer, stmts: IrStmt[], check: IrExpr): IrExpr {
  if (valueMessage === null || check.kind !== "libCall") return check;
  const [verdict, ...rest] = check.args;
  const local = lowerer.declareHiddenLocal("%assertDeepVerdict", BOOL);
  afterMessage(stmts, { kind: "varDecl", localId: local.id, init: verdict!, loc: check.loc });
  return { ...check, args: [varRef(local.id, BOOL, check.loc), ...rest] };
}

/** A typed strict deep comparison whose message can run code: Node
 * evaluates both operands, then the message, then compares, so a message
 * that mutates an operand changes the verdict. The operands are held in
 * locals, the message runs after them, and the comparison after it. A
 * message that cannot run code keeps the direct call. */
function strictDeepCheck(
  lowerer: Lowerer,
  messageNode: ts.Expression | undefined,
  a: IrExpr,
  b: IrExpr,
  msg: IrExpr,
  check: (a: IrExpr, b: IrExpr, msg: IrExpr) => IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (!messageMayRunCode(messageNode)) return check(a, b, msg);
  const stmts: IrStmt[] = [];
  const aValue = holdOperand(lowerer, stmts, a, "%assertDeepA", loc);
  const bValue = holdOperand(lowerer, stmts, b, "%assertDeepB", loc);
  const message =
    valueMessage === null ? stableValue(lowerer, stmts, msg, "%assertDeepMessage", loc) : msg;
  return sequenced(
    stmts,
    verdictAfterMessage(lowerer, stmts, check(aValue, bValue, message)),
    loc,
  );
}

/** VOID/never results are usable as statements and concise arrow bodies
 * only (the lower-dgram stance): nothing downstream can consume them. */
function requireStatementPosition(lowerer: Lowerer, call: ts.CallExpression, what: string): void {
  if (resultIsDiscarded(call)) return;
  lowerer.noLowering(
    `using the result of ${what}`,
    call,
    "the result is void — call it as its own statement",
  );
}

/** The message the runtime reads from a registered value
 * (SCR_ASSERT_VALUE_MESSAGE in scr_assert.h). */
const VALUE_MESSAGE = "\u0001scriptc:assert-message-value";

/** A message argument that is not a string, met while one assertion
 * lowers (withValueMessage). `fail` marks assert.fail's message, which
 * Node uses for every value but null and undefined. */
let valueMessage: {
  value: IrExpr;
  has: string;
  text: string;
  fail: boolean;
  present: boolean;
  after: IrStmt[];
} | null = null;

/** The optional trailing message argument: Node accepts a string or an
 * Error (throwing the Error itself) — the STRING form lowers; a literal
 * `undefined` counts as omitted (Node's `message == null` test). Returns
 * the libCall's (msg, hasMsg) pair — a "" dummy when omitted, so the
 * runtime can distinguish an omitted message from an empty one. Any other
 * value that crosses into the checked-dynamic tree (an untyped
 * `failures.join('')`, an Error) is registered with the runtime at the call
 * instead (withValueMessage). */
function lowerMessageArg(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  loc: SrcLoc,
  fail = false,
  present = false,
): { msg: IrExpr; hasMsg: IrExpr } {
  if (!node || (ts.isIdentifier(node) && node.text === "undefined")) {
    return { msg: { kind: "strLit", value: "", type: STRING, loc }, hasMsg: boolLit(false, loc) };
  }
  const msg = lowerer.lowerExpr(node);
  if (msg.type.kind === "string") return { msg, hasMsg: boolLit(true, loc) };
  const value =
    valueMessage === null && (msg.type.kind === "dyn" || lowerer.dynConvertible(msg.type))
      ? lowerer.coerceToExpected(msg, DYN)
      : null;
  if (value === null || value.type.kind !== "dyn") {
    lowerer.noLowering(
      `assert messages of type '${lowerer.fmt(msg.type)}'`,
      node,
      "only string messages lower (Node also accepts an Error to throw — construct and throw it directly)",
    );
  }
  const has = lowerer.declareHiddenLocal("assert.hasMessage", BOOL);
  const text = lowerer.declareHiddenLocal("assert.messageText", STRING);
  valueMessage = { value, has: has.id, text: text.id, fail, present, after: [] };
  return { msg: varRef(text.id, STRING, loc), hasMsg: varRef(has.id, BOOL, loc) };
}

/** Lowers one assertion; a message value met on the way is evaluated after
 * the assertion's other arguments, as Node evaluates them. A null or
 * undefined message is omitted (Node's `message == null` test); a truthy
 * one is registered with the runtime, which the failure reads; any other
 * value is the empty message, which Node's comparison diffs treat as no
 * message too (createErrDiff tests the message's truthiness). */
function withValueMessage(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  lower: () => IrExpr | null,
): IrExpr | null {
  const outer = valueMessage;
  valueMessage = null;
  try {
    const lowered = lower();
    const message = valueMessage as {
      value: IrExpr;
      has: string;
      text: string;
      fail: boolean;
      present: boolean;
      after: IrStmt[];
    } | null;
    if (lowered === null || message === null) return lowered;
    // assert.ok's statements evaluate the value first; its call is last.
    const before = lowered.kind === "seqExpr" ? lowered.stmts : [];
    const call = lowered.kind === "seqExpr" ? lowered.result : lowered;
    if (call.kind !== "libCall") {
      lowerer.noLowering(
        "assert messages that are not strings in this assertion form",
        expr,
        "pass a string message",
      );
    }
    const stmts: IrStmt[] = [...before];
    // An argument computed from the message (assert.fail's generated flag)
    // reads it after the declarations below; the others are evaluated first.
    const messageRef = (e: IrExpr): boolean =>
      e.kind === "varRef" && (e.localId === message.has || e.localId === message.text);
    const mentions = (e: IrExpr): boolean =>
      !everyExpr(e, { stmt: () => true, expr: (each) => !messageRef(each) });
    const args = call.args.map((arg, index) =>
      mentions(arg) ? arg : stableValue(lowerer, stmts, arg, `assert.arg${index}`, loc),
    );
    // Node records the failure's actual, expected and operator after every
    // argument has run, the message included: a message that runs an
    // assertion of its own must not leave the outer failure's record stale
    // or cleared. The lowering emits the record among its statements, so it
    // moves behind the message setup here.
    const records = stmts.filter(isFailureRecord);
    for (const record of records) stmts.splice(stmts.lastIndexOf(record), 1);
    const local = lowerer.declareHiddenLocal("assert.message", DYN);
    const value = varRef(local.id, DYN, loc);
    // The runtime reports a registered value: a truthy one for the other
    // methods, any value but null and undefined for assert.fail (Node's
    // `actual == null` test), whose other values read "Failed".
    const registered: IrExpr =
      message.fail || message.present
        ? varRef(message.has, BOOL, loc)
        : { kind: "dynTest", test: "truthy", value, type: BOOL, loc };
    const setup: IrStmt[] = [
      { kind: "varDecl", localId: local.id, init: message.value, loc },
      {
        kind: "varDecl",
        localId: message.has,
        init: { kind: "dynTest", test: "nullish", negated: true, value, type: BOOL, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: message.text,
        init: {
          kind: "ternary",
          cond: registered,
          then: strLit(VALUE_MESSAGE, loc),
          else_: strLit(message.fail ? "Failed" : "", loc),
          type: STRING,
          loc,
        },
        loc,
      },
    ];
    // The runtime holds a registered message in one thread-local slot, and
    // an assertion with its own registered message, run by a getter or a
    // predicate the verdict reaches, overwrites and clears that slot. The
    // message is evaluated and held above, in argument order, but registered
    // only after the verdict, right before the statement or call that reads
    // it.
    const register: IrStmt = {
      kind: "if",
      cond: registered,
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "assert.messageValue",
            args: [value, { kind: "dynTest", test: "error", value, type: BOOL, loc }],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    };
    const setupAt = stmts.findIndex(
      (stmt) => !everyStmt(stmt, { stmt: () => true, expr: (each) => !messageRef(each) }),
    );
    if (setupAt < 0) {
      stmts.push(...setup);
      stmts.push(...records, ...message.after, register);
    } else {
      // A lowering whose failing branch is one of its own statements reads
      // the message there: the registration goes right before it.
      stmts.splice(setupAt, 0, ...setup, register);
      stmts.push(...records, ...message.after);
    }
    stmts.push({ kind: "exprStmt", expr: { ...call, args }, loc });
    return {
      kind: "seqExpr",
      stmts,
      result: { kind: "libCall", fn: "assert.messageClear", args: [], type: VOID, loc },
      type: VOID,
      loc,
    };
  } finally {
    valueMessage = outer;
  }
}

/** The module-function dispatch — the spoke's entry, called from both the
 * named-import and namespace/default-import call paths. Null for other
 * modules and for members with no lowering (the module tables' fence
 * takes over, module-qualified with the surfaces.ts hints). */
export function lowerAssertModuleCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (bi.module !== "assert" && bi.module !== "assert/strict") return null;
  return withValueMessage(lowerer, expr, loc, () => lowerAssertMember(lowerer, expr, bi, loc));
}

function lowerAssertMember(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  switch (canonicalAssertMember(bi.module, bi.member)) {
    case "ok":
      return lowerAssertOk(lowerer, expr, loc);
    case "equal":
      return lowerAssertLooseEqual(lowerer, expr, loc, false);
    case "notEqual":
      return lowerAssertLooseEqual(lowerer, expr, loc, true);
    case "strictEqual":
      return lowerAssertEqual(lowerer, expr, loc, false, false);
    case "notStrictEqual":
      return lowerAssertEqual(lowerer, expr, loc, true, false);
    case "deepStrictEqual":
      return lowerAssertEqual(lowerer, expr, loc, false, true);
    case "notDeepStrictEqual":
      return lowerAssertEqual(lowerer, expr, loc, true, true);
    case "deepEqual":
      return lowerAssertLooseDeep(lowerer, expr, loc, false);
    case "notDeepEqual":
      return lowerAssertLooseDeep(lowerer, expr, loc, true);
    case "partialDeepStrictEqual":
      return lowerAssertPartialDeep(lowerer, expr, loc);
    case "fail":
      return lowerAssertFail(lowerer, expr, loc);
    case "match":
      return lowerAssertMatch(lowerer, expr, loc, false);
    case "doesNotMatch":
      return lowerAssertMatch(lowerer, expr, loc, true);
    case "throws":
      return lowerAssertThrows(lowerer, expr, loc);
    case "doesNotThrow":
      return lowerAssertThrows(lowerer, expr, loc, true);
    case "rejects":
      return lowerAssertRejects(lowerer, expr, loc, false);
    case "doesNotReject":
      return lowerAssertRejects(lowerer, expr, loc, true);
    case "ifError":
      return lowerAssertIfError(lowerer, expr, loc);
    default:
      return null;
  }
}

function looseAssertTypeSupported(lowerer: Lowerer, type: IrType): boolean {
  if (
    type.kind === "f64" ||
    type.kind === "bigint" ||
    type.kind === "string" ||
    type.kind === "bool" ||
    type.kind === "symbol" ||
    isUnitType(type)
  ) {
    return true;
  }
  if (type.kind !== "union") return false;
  const def = lowerer.unions.get(type.unionId);
  return def !== undefined && def.arms.every((arm) => looseAssertTypeSupported(lowerer, arm));
}

/** assert.strictEqual / notStrictEqual over a union of one composite and
 * units: the tags decide which arms hold and the composite compares by
 * Object.is, so the operands are boxed only to render a failure message.
 * Null for every other shape, which lowerAssertEqual's own rules handle. */
function lowerStrictNullable(
  lowerer: Lowerer,
  a: IrExpr,
  b: IrExpr,
  aNode: ts.Expression,
  bNode: ts.Expression,
  negated: boolean,
  msg: IrExpr,
  hasMsg: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  const unionSide = a.type.kind === "union" ? a : b.type.kind === "union" ? b : null;
  if (unionSide === null || unionSide.type.kind !== "union") return null;
  const unionId = unionSide.type.unionId;
  const arms = lowerer.unions.get(unionId)?.arms;
  if (arms === undefined) return null;
  const scalarArm = (arm: IrType): boolean =>
    arm.kind === "f64" || arm.kind === "string" || arm.kind === "bool" || isUnitType(arm);
  const boxable = (arm: IrType): boolean =>
    isUnitType(arm) ||
    (isDynTypedRefType(arm) && !lowerer.isSubclassOf(arm.className, "%Error")) ||
    DYN_HANDLE_KINDS.has(arm.kind) ||
    (arm.kind !== "bytes" && lowerer.dynConvertible(arm));
  if (!arms.every(boxable)) return null;
  if (!arms.some((arm) => !scalarArm(arm))) return null;
  if (arms.some((arm) => typeReachesCycle(lowerer, arm))) return null;
  if (arms.some((arm) => arm.kind !== "func" && typeReachesFunction(lowerer, arm))) return null;
  const otherSide = unionSide === a ? b : a;
  const bothUnions = a.type.kind === "union" && b.type.kind === "union";
  if (bothUnions && !typeEquals(a.type, b.type)) return null;
  const sameArm = (arm: IrType, left: IrExpr, right: IrExpr): IrExpr | null => {
    if (arm.kind === "f64")
      return { kind: "libCall", fn: "assert.sameValue", args: [left, right], type: BOOL, loc };
    if (arm.kind === "string")
      return { kind: "strEq", negated: false, left, right, type: BOOL, loc };
    if (
      arm.kind === "bool" ||
      isDynTypedRefType(arm) ||
      DYN_HANDLE_KINDS.has(arm.kind) ||
      arm.kind === "func" ||
      arm.kind === "record" ||
      arm.kind === "array" ||
      arm.kind === "map" ||
      arm.kind === "set"
    )
      return { kind: "bin", op: "===", left, right, type: BOOL, loc };
    return null;
  };
  const holds = (value: IrExpr, tag: number): IrExpr => ({
    kind: "unionIsTag",
    unionId,
    tag,
    negated: false,
    value,
    type: BOOL,
    loc,
  });
  const narrow = (value: IrExpr, tag: number, type: IrType): IrExpr => ({
    kind: "unionNarrow",
    unionId,
    tag,
    value,
    type,
    loc,
  });
  const stmts: IrStmt[] = [];
  /** Both operands are evaluated once, left to right, whatever the
   * verdict: a unit- or void-typed side keeps its effects and the
   * comparison reads a fresh unit. */
  const stabilize = (e: IrExpr, name: string): IrExpr => {
    if (isUnitOperandType(e.type)) {
      evaluateUnitOperand(stmts, e);
      return unitOperandValue(e.type, loc);
    }
    const local = lowerer.declareHiddenLocal(name, e.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: e, loc });
    return varRef(local.id, e.type, loc);
  };
  const aValue = stabilize(a, "%assertStrictLeft");
  const bValue = stabilize(b, "%assertStrictRight");
  let equal: IrExpr | null = null;
  if (!bothUnions) {
    if (isUnitOperandType(otherSide.type)) {
      // A void-typed expression is undefined at run time, so it matches the
      // union's undefined arm.
      const tag = lowerer.armTag(
        unionId,
        otherSide.type.kind === "void" ? UNDEFINED_T : otherSide.type,
      );
      equal = tag < 0 ? boolLit(false, loc) : holds(unionSide === a ? aValue : bValue, tag);
    } else {
      const matches = arms.filter((arm) => typeEquals(arm, otherSide.type));
      const nonUnits = arms.filter((arm) => !isUnitType(arm));
      if (matches.length === 1 && nonUnits.length === 1 && !scalarArm(matches[0]!)) {
        const tag = lowerer.armTag(unionId, matches[0]!);
        const unionValue = unionSide === a ? aValue : bValue;
        const plainValue = unionSide === a ? bValue : aValue;
        const same =
          tag < 0 ? null : sameArm(matches[0]!, narrow(unionValue, tag, matches[0]!), plainValue);
        if (same !== null)
          equal = {
            kind: "ternary",
            cond: holds(unionValue, tag),
            then: same,
            else_: boolLit(false, loc),
            type: BOOL,
            loc,
          };
      }
    }
  } else {
    equal = boolLit(false, loc);
    for (const arm of arms) {
      const tag = lowerer.armTag(unionId, arm);
      if (tag < 0) return null;
      const held: IrExpr = {
        kind: "logical",
        op: "&&",
        left: holds(aValue, tag),
        right: holds(bValue, tag),
        type: BOOL,
        loc,
      };
      let armEqual: IrExpr = held;
      if (!isUnitType(arm)) {
        const same = sameArm(arm, narrow(aValue, tag, arm), narrow(bValue, tag, arm));
        if (same === null) return null;
        armEqual = { kind: "logical", op: "&&", left: held, right: same, type: BOOL, loc };
      }
      equal = { kind: "logical", op: "||", left: equal, right: armEqual, type: BOOL, loc };
    }
    for (const left of arms) {
      for (const right of arms) {
        if (typeEquals(left, right) || left.kind !== "object" || right.kind !== "object") continue;
        const common = lowerer.isSubclassOf(left.className, right.className)
          ? right
          : lowerer.isSubclassOf(right.className, left.className)
            ? left
            : null;
        if (common === null) continue;
        const leftTag = lowerer.armTag(unionId, left);
        const rightTag = lowerer.armTag(unionId, right);
        if (leftTag < 0 || rightTag < 0) return null;
        const view = (value: IrExpr, type: IrType): IrExpr =>
          typeEquals(value.type, type) ? value : { kind: "upcast", value, type, loc };
        const pair: IrExpr = {
          kind: "logical",
          op: "&&",
          left: {
            kind: "logical",
            op: "&&",
            left: holds(aValue, leftTag),
            right: holds(bValue, rightTag),
            type: BOOL,
            loc,
          },
          right: {
            kind: "bin",
            op: "===",
            left: view(narrow(aValue, leftTag, left), common),
            right: view(narrow(bValue, rightTag, right), common),
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        };
        equal = { kind: "logical", op: "||", left: equal, right: pair, type: BOOL, loc };
      }
    }
  }
  if (equal === null) return null;
  const box = (e: IrExpr, node: ts.Expression): IrExpr => {
    if (e.kind === "unitLit") return { kind: "dynFrom", value: e, type: DYN, loc: e.loc };
    const fnName = e.type.kind === "func" ? jsFuncNameOf(node, lowerer) : null;
    return {
      kind: "dynFrom",
      value: e,
      ...(fnName !== null ? { fnName } : {}),
      type: DYN,
      loc: e.loc,
    };
  };
  const message = stableValue(lowerer, stmts, msg, "%assertStrictMessage", loc);
  const hasMessage = stableValue(lowerer, stmts, hasMsg, "%assertStrictHasMessage", loc);
  const verdict = stableValue(lowerer, stmts, equal, "%assertStrictVerdict", loc);
  stmts.push({
    kind: "if",
    cond: negated ? verdict : notExpr(verdict, loc),
    then: [
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "assert.refResult",
          args: [
            box(aValue, aNode),
            box(bValue, bNode),
            boolLit(negated, loc),
            message,
            hasMessage,
          ],
          type: VOID,
          loc,
        },
        loc,
      },
    ],
    else_: null,
    loc,
  });
  return {
    kind: "seqExpr",
    stmts,
    result: { kind: "libCall", fn: "assert.messageClear", args: [], type: VOID, loc },
    type: VOID,
    loc,
  };
}

/** assert.equal / assert.notEqual over statically represented primitives.
 * The shared Abstract Equality kernel owns coercion; this wrapper adds
 * Node v24's legacy NaN-equals-NaN exception and the exact one-line
 * generated message. Both values stabilize first so comparison and
 * inspection never re-evaluate user expressions. */
function lowerAssertLooseEqual(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  negated: boolean,
): IrExpr {
  const surface = negated ? "assert.notEqual" : "assert.equal";
  requireStatementPosition(lowerer, expr, surface);
  if (expr.arguments.nodes.length < 2 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(`${surface} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  const aNode = expr.arguments.nodes[0];
  const bNode = expr.arguments.nodes[1];
  if (!aNode || !bNode)
    throw new InternalCompilerError(`${surface} arity fence returned unexpectedly`);
  const left = lowerer.lowerExpr(aNode);
  const right = lowerer.lowerExpr(bNode);
  if (
    !looseAssertTypeSupported(lowerer, left.type) ||
    !looseAssertTypeSupported(lowerer, right.type) ||
    !abstractEqualitySupported(lowerer, left.type, right.type)
  ) {
    lowerer.noLowering(
      `${surface} of '${lowerer.fmt(left.type)}' and '${lowerer.fmt(right.type)}' values`,
      expr,
      "legacy equality lowers for primitive and primitive-union operands; object-to-primitive coercion can execute user-defined valueOf/toString methods",
    );
  }

  const stmts: IrStmt[] = [];
  const stable = (value: IrExpr, name: string): IrExpr => {
    if (isUnitType(value.type)) {
      evaluateUnitOperand(stmts, value);
      return unitOperandValue(value.type, loc);
    }
    const local = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, value.type, loc);
  };
  const a = stable(left, "%assertLooseA");
  const b = stable(right, "%assertLooseB");
  const equal = stableValue(
    lowerer,
    stmts,
    abstractEqualityExpr(lowerer, a, b, loc, true),
    "%assertLooseEqual",
    loc,
  );
  const failing = negated ? equal : notExpr(equal, loc);
  const { msg, hasMsg } = lowerMessageArg(lowerer, expr.arguments.nodes[2], loc);
  // The message is an argument like any other, so it runs before the record
  // (a non-string one is registered by withValueMessage, whose setup the
  // record follows).
  const message =
    valueMessage === null ? stableValue(lowerer, stmts, msg, "%assertLooseMessage", loc) : msg;
  stmts.push(recordOnFailure(lowerer, failing, a, b, negated ? "!=" : "==", loc));
  // The operands are inspected only for the failure message.
  const inspectOnFailure = (value: IrExpr): IrExpr => ({
    kind: "ternary",
    cond: failing,
    then: inspectExpr(lowerer, value.type, value, numLit(0, loc), numLit(2, loc), loc),
    else_: strLit("", loc),
    type: STRING,
    loc,
  });
  const actual = inspectOnFailure(a);
  const expected = inspectOnFailure(b);
  const result: IrExpr = {
    kind: "libCall",
    fn: "assert.looseResult",
    args: [equal, boolLit(negated, loc), actual, expected, message, hasMsg],
    type: VOID,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: VOID, loc };
}

/** The two compared operands. A context-free EMPTY array literal on
 * either side has no element type of its own (`deepStrictEqual(
 * ee.listeners('x'), [])` — the checker says any[]): it adopts the OTHER
 * side's array type. Literals have no side effects, so lowering order is
 * unobservable. */
function lowerComparedOperands(
  lowerer: Lowerer,
  aNode: ts.Expression,
  bNode: ts.Expression,
  loc: SrcLoc,
): { a: IrExpr; b: IrExpr } {
  const emptyArrayLit = (n: ts.Expression): boolean =>
    ts.isArrayLiteralExpression(n) && n.elements.nodes.length === 0;
  const emptyOf = (t: IrType): IrExpr => ({ kind: "arrayLit", elems: [], type: t, loc });
  // A dyn other side adopts number[] — the dyn array a boxed empty
  // literal builds is elementless, so any elem type serves.
  const adoptedEmpty = (other: IrType): IrExpr | null =>
    other.kind === "array"
      ? emptyOf(other)
      : other.kind === "dyn"
        ? emptyOf({ kind: "array", elem: F64 })
        : null;
  if (emptyArrayLit(aNode) && !emptyArrayLit(bNode)) {
    const b = lowerer.lowerExpr(bNode);
    return { a: adoptedEmpty(b.type) ?? lowerer.lowerExpr(aNode), b };
  }
  const a = lowerer.lowerExpr(aNode);
  const b = emptyArrayLit(bNode)
    ? (adoptedEmpty(a.type) ?? lowerer.lowerExpr(bNode))
    : lowerer.lowerExpr(bNode);
  return { a, b };
}

/** True when a union occurs anywhere in `t`'s value structure. */
function typeHasUnion(lowerer: Lowerer, t: IrType, visiting: Set<string>): boolean {
  switch (t.kind) {
    case "union":
      return true;
    case "array":
    case "set":
      return typeHasUnion(lowerer, t.elem, visiting);
    case "map":
      return typeHasUnion(lowerer, t.key, visiting) || typeHasUnion(lowerer, t.value, visiting);
    case "record": {
      if (visiting.has(t.shapeId)) return false;
      visiting.add(t.shapeId);
      const shape = lowerer.shapes.get(t.shapeId);
      return shape?.fields.some((f) => typeHasUnion(lowerer, f.type, visiting)) ?? false;
    }
    default:
      return false;
  }
}

/** assert.deepEqual / notDeepEqual: Node's loose deep comparison. Two
 * operands of one union-free static type compare through the per-type
 * helper in its loose mode (numbers under ==, typed arrays without the
 * Buffer brand); everything else crosses into the checked-dynamic tree
 * and compares there. Types that can be cyclic are refused: the failure
 * message renders the values, which needs their checked-dynamic copy. */
function lowerAssertLooseDeep(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  negated: boolean,
): IrExpr {
  const surface = negated ? "assert.notDeepEqual" : "assert.deepEqual";
  requireStatementPosition(lowerer, expr, surface);
  if (expr.arguments.nodes.length < 2 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(`${surface} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  const aNode = expr.arguments.nodes[0]!;
  const bNode = expr.arguments.nodes[1]!;
  const { a, b } = lowerComparedOperands(lowerer, aNode, bNode, loc);
  // Both operands run once, in order, and the message follows them. The
  // checked-dynamic copies are made after that, as Node inspects the values
  // when it builds the error, so a later argument's mutation is rendered.
  const stmts: IrStmt[] = [];
  const aValue = holdOperand(lowerer, stmts, a, "%assertLooseDeepA", loc);
  const bValue = holdOperand(lowerer, stmts, b, "%assertLooseDeepB", loc);
  const { msg, hasMsg } = lowerMessageArg(lowerer, expr.arguments.nodes[2], loc);
  const message =
    valueMessage === null ? stableValue(lowerer, stmts, msg, "%assertLooseDeepMessage", loc) : msg;
  refuseUnrenderedDeepOperands(
    lowerer,
    surface,
    [
      [aValue, aNode],
      [bValue, bNode],
    ],
    "loose",
  );
  if (
    typeEquals(a.type, b.type) &&
    a.type.kind !== "dyn" &&
    // Functions box with their source names for the message.
    a.type.kind !== "func" &&
    !isUnitOperandType(a.type) &&
    deepUnsupportedReason(lowerer, a.type, new Set()) === null &&
    !typeHasUnion(lowerer, a.type, new Set())
  ) {
    const verdictOf =
      a.type.kind === "bytes"
        ? (x: IrExpr, y: IrExpr): IrExpr => ({
            kind: "libCall",
            fn: "assert.looseBytesEq",
            args: [x, y],
            type: BOOL,
            loc,
          })
        : (x: IrExpr, y: IrExpr): IrExpr => ({
            kind: "call",
            callee: deepEqHelper(lowerer, a.type, loc, true),
            args: [x, y],
            type: BOOL,
            loc,
          });
    return sequenced(
      stmts,
      verdictAfterMessage(
        lowerer,
        stmts,
        deepCheckCall(
          lowerer,
          aValue,
          bValue,
          "loose",
          verdictOf,
          negated,
          message,
          hasMsg,
          loc,
          "loose",
        ),
      ),
      loc,
    );
  }
  return sequenced(
    stmts,
    {
      kind: "libCall",
      fn: "assert.looseDeepDyn",
      args: [
        boxAfterMessage(
          lowerer,
          surface,
          stmts,
          aValue,
          aNode,
          aValue,
          bValue,
          "%assertLooseDeepBoxA",
          loc,
        ),
        boxAfterMessage(
          lowerer,
          surface,
          stmts,
          bValue,
          bNode,
          aValue,
          bValue,
          "%assertLooseDeepBoxB",
          loc,
        ),
        boolLit(negated, loc),
        message,
        hasMsg,
      ],
      type: VOID,
      loc,
    },
    loc,
  );
}

/** The operand types the checked-dynamic deep comparisons refuse: types
 * that can be cyclic, and structures holding functions. Their failure
 * messages render the checked-dynamic copy, which a cyclic value does not
 * have and in which a nested function loses its source name. */
function refuseUnrenderedDeepOperands(
  lowerer: Lowerer,
  surface: string,
  operands: readonly (readonly [IrExpr, ts.Expression])[],
  hintFor: "loose" | "partial",
): void {
  for (const [value, node] of operands) {
    if (value.type.kind !== "dyn" && typeReachesCycle(lowerer, value.type)) {
      lowerer.noLowering(
        `${surface} of '${lowerer.fmt(value.type)}' values`,
        node,
        `recursive types have no ${hintFor} deep comparison — deepStrictEqual compares them`,
      );
    }
    if (value.type.kind !== "func" && typeReachesFunction(lowerer, value.type)) {
      lowerer.noLowering(
        `${surface} of '${lowerer.fmt(value.type)}' values`,
        node,
        `structures holding functions have no ${hintFor} deep comparison — compare the functions with strictEqual`,
      );
    }
  }
}

/** The checked-dynamic copy of a held operand, made where Node makes it:
 * after every argument ran, so an argument that mutates the operand is
 * rendered in the failure message. */
function boxAfterMessage(
  lowerer: Lowerer,
  surface: string,
  stmts: IrStmt[],
  value: IrExpr,
  node: ts.Expression,
  a: IrExpr,
  b: IrExpr,
  name: string,
  loc: SrcLoc,
): IrExpr {
  const boxed = boxDeepOperand(lowerer, surface, value, node, a, b);
  // A checked-dynamic operand already is the reference the runtime reads.
  if (boxed.kind !== "dynFrom") return boxed;
  const local = lowerer.declareHiddenLocal(name, DYN);
  afterMessage(stmts, { kind: "varDecl", localId: local.id, init: boxed, loc });
  return varRef(local.id, DYN, loc);
}

/** An operand as the checked-dynamic value the runtime comparisons take;
 * a function boxes with its source name for the message. */
function boxDeepOperand(
  lowerer: Lowerer,
  surface: string,
  e: IrExpr,
  node: ts.Expression,
  a: IrExpr,
  b: IrExpr,
): IrExpr {
  if (e.type.kind === "dyn") return e;
  if (isUnitOperandType(e.type)) return boxUnitOperand(e);
  const convertible =
    (e.type.kind === "object" && e.type.className === "%Error") || lowerer.dynConvertible(e.type);
  if (!convertible) {
    lowerer.noLowering(
      `${surface} of '${lowerer.fmt(a.type)}' and '${lowerer.fmt(b.type)}' values`,
      node,
      "both sides must convert into the checked-dynamic tree (primitives, functions, arrays, records, Maps, Sets, typed arrays and errors)",
    );
  }
  const fnName = e.type.kind === "func" ? jsFuncNameOf(node, lowerer) : null;
  return {
    kind: "dynFrom",
    value: e,
    ...(fnName !== null ? { fnName } : {}),
    type: DYN,
    loc: e.loc,
  };
}

/** assert.partialDeepStrictEqual: Node's partial deep comparison (the
 * expected value contained in the actual one), over the checked-dynamic
 * copies of both operands. */
function lowerAssertPartialDeep(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  const surface = "assert.partialDeepStrictEqual";
  requireStatementPosition(lowerer, expr, surface);
  if (expr.arguments.nodes.length < 2 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(`${surface} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  const aNode = expr.arguments.nodes[0]!;
  const bNode = expr.arguments.nodes[1]!;
  const { a, b } = lowerComparedOperands(lowerer, aNode, bNode, loc);
  // Both operands run once, in order, and the message follows them. The
  // checked-dynamic copies are made after that, as Node inspects the values
  // when it builds the error, so a later argument's mutation is rendered.
  const stmts: IrStmt[] = [];
  const aValue = holdOperand(lowerer, stmts, a, "%assertPartialA", loc);
  const bValue = holdOperand(lowerer, stmts, b, "%assertPartialB", loc);
  const { msg, hasMsg } = lowerMessageArg(lowerer, expr.arguments.nodes[2], loc);
  const message =
    valueMessage === null ? stableValue(lowerer, stmts, msg, "%assertPartialMessage", loc) : msg;
  refuseUnrenderedDeepOperands(
    lowerer,
    surface,
    [
      [aValue, aNode],
      [bValue, bNode],
    ],
    "partial",
  );
  // Functions box with their source names for the message.
  if (
    a.type.kind !== "dyn" &&
    b.type.kind !== "dyn" &&
    a.type.kind !== "func" &&
    b.type.kind !== "func" &&
    !isUnitOperandType(a.type) &&
    !isUnitOperandType(b.type)
  ) {
    // The typed verdict never reads the checked-dynamic copies, but both
    // operands must still convert into that tree: boxing them refuses the
    // ones that cannot, and the copies themselves are not emitted.
    boxDeepOperand(lowerer, surface, aValue, aNode, aValue, bValue);
    boxDeepOperand(lowerer, surface, bValue, bNode, aValue, bValue);
    // Statically typed operands compare through the typed partial
    // comparison; only subtrees it does not cover cross into the
    // checked-dynamic tree.
    return sequenced(
      stmts,
      verdictAfterMessage(
        lowerer,
        stmts,
        deepCheckCall(
          lowerer,
          aValue,
          bValue,
          "partial",
          (x, y) => partialEqExpr(lowerer, x, y, loc),
          false,
          message,
          hasMsg,
          loc,
          "partial",
        ),
      ),
      loc,
    );
  }
  const boxedA = boxAfterMessage(
    lowerer,
    surface,
    stmts,
    aValue,
    aNode,
    aValue,
    bValue,
    "%assertPartialBoxA",
    loc,
  );
  const boxedB = boxAfterMessage(
    lowerer,
    surface,
    stmts,
    bValue,
    bNode,
    aValue,
    bValue,
    "%assertPartialBoxB",
    loc,
  );
  return sequenced(
    stmts,
    {
      kind: "libCall",
      fn: "assert.partialDeepDyn",
      args: [boxedA, boxedB, message, hasMsg],
      type: VOID,
      loc,
    },
    loc,
  );
}

const SCALAR_KINDS: ReadonlySet<string> = new Set(["f64", "string", "bool", "bigint", "symbol"]);

/** Node's partial deep comparison of `x` (actual) and `y` (expected), two
 * side-effect-free reads of statically typed values. Scalars compare by
 * Object.is, mismatched primitive kinds are unequal, unions dispatch on
 * their tags, and arrays and records compare through the lifted helper;
 * every other pair compares as checked-dynamic values. */
function partialEqExpr(lowerer: Lowerer, x: IrExpr, y: IrExpr, loc: SrcLoc): IrExpr {
  const ta = x.type;
  const tb = y.type;
  const helperCall = (): IrExpr => ({
    kind: "call",
    callee: partialEqHelper(lowerer, ta, tb, loc),
    args: [x, y],
    type: BOOL,
    loc,
  });
  // A unit value against a union: equal exactly when the union holds it.
  const unitAgainstUnion = (unit: IrType, union: IrType, value: IrExpr): IrExpr | null => {
    if (!isUnitType(unit) || union.kind !== "union") return null;
    const tag = lowerer.armTag(union.unionId, unit);
    if (tag < 0) return boolLit(false, loc);
    return {
      kind: "unionIsTag",
      unionId: union.unionId,
      tag,
      negated: false,
      value,
      type: BOOL,
      loc,
    };
  };
  const unitCase = unitAgainstUnion(ta, tb, y) ?? unitAgainstUnion(tb, ta, x);
  if (unitCase) return unitCase;
  if (ta.kind === "union" || tb.kind === "union") return helperCall();
  if (isUnitType(ta) || isUnitType(tb)) return boolLit(ta.kind === tb.kind, loc);
  if (SCALAR_KINDS.has(ta.kind) && SCALAR_KINDS.has(tb.kind)) {
    if (ta.kind !== tb.kind) return boolLit(false, loc);
    switch (ta.kind) {
      case "f64":
        return { kind: "libCall", fn: "assert.sameValue", args: [x, y], type: BOOL, loc };
      case "bigint":
        return { kind: "libCall", fn: "bigint.eq", args: [x, y], type: BOOL, loc };
      case "string":
        return { kind: "strEq", negated: false, left: x, right: y, type: BOOL, loc };
      default:
        return { kind: "bin", op: "===", left: x, right: y, type: BOOL, loc };
    }
  }
  const composite = (t: IrType): boolean => t.kind === "array" || t.kind === "record";
  if (
    (ta.kind === "array" && tb.kind === "array") ||
    (ta.kind === "record" &&
      tb.kind === "record" &&
      lowerer.shapes.get(ta.shapeId)?.indexValue === undefined &&
      lowerer.shapes.get(tb.shapeId)?.indexValue === undefined)
  ) {
    return helperCall();
  }
  // A primitive never partially equals an array or a record.
  if (
    (SCALAR_KINDS.has(ta.kind) && composite(tb)) ||
    (composite(ta) && SCALAR_KINDS.has(tb.kind))
  ) {
    return boolLit(false, loc);
  }
  return {
    kind: "libCall",
    fn: "assert.partialEqDyn",
    args: [
      x.type.kind === "dyn" ? x : { kind: "dynFrom", value: x, type: DYN, loc },
      y.type.kind === "dyn" ? y : { kind: "dynFrom", value: y, type: DYN, loc },
    ],
    type: BOOL,
    loc,
  };
}

/** The interned `%assert.pdeq.<n>(a, b): boolean` for one pair of static
 * types: union tag dispatch, ordered-subsequence arrays (partialArrayEquiv),
 * or records compared over the expected shape's present fields. */
function partialEqHelper(lowerer: Lowerer, ta: IrType, tb: IrType, loc: SrcLoc): string {
  const key = `assert.pdeq:${typeKey(ta)}|${typeKey(tb)}`;
  const existing = lowerer.assertHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%assert.pdeq", key);
  lowerer.assertHelpers.set(key, name);
  const a = (): IrExpr => varRef("a.0", ta, loc);
  const b = (): IrExpr => varRef("b.0", tb, loc);
  const ret = (value: IrExpr): IrStmt => ({ kind: "return", value, loc });
  const not = (operand: IrExpr): IrExpr => notExpr(operand, loc);
  const bailIf = (cond: IrExpr): IrStmt => ({
    kind: "if",
    cond,
    then: [ret(boolLit(false, loc))],
    else_: null,
    loc,
  });
  const locals: { id: string; name: string; type: IrType; mutable: boolean }[] = [
    { id: "a.0", name: "a", type: ta, mutable: false },
    { id: "b.0", name: "b", type: tb, mutable: false },
  ];
  let body: IrStmt[];
  const unionDispatch = (side: "a" | "b"): IrStmt[] => {
    const t = side === "a" ? ta : tb;
    if (t.kind !== "union")
      throw new InternalCompilerError("partial union dispatch over a non-union");
    const def = lowerer.unions.get(t.unionId);
    if (!def) throw new InternalCompilerError(`partial deep-equal of unknown union ${t.unionId}`);
    const value = side === "a" ? a() : b();
    const stmts: IrStmt[] = def.arms.map((arm, tag) => {
      const narrowed: IrExpr = {
        kind: "unionNarrow",
        unionId: t.unionId,
        tag,
        value,
        type: arm,
        loc,
      };
      return {
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: t.unionId,
          tag,
          negated: false,
          value,
          type: BOOL,
          loc,
        },
        then: [
          ret(
            side === "a"
              ? partialEqExpr(lowerer, narrowed, b(), loc)
              : partialEqExpr(lowerer, a(), narrowed, loc),
          ),
        ],
        else_: null,
        loc,
      };
    });
    stmts.push(ret(boolLit(false, loc)));
    return stmts;
  };
  if (ta.kind === "union") {
    body = unionDispatch("a");
  } else if (tb.kind === "union") {
    body = unionDispatch("b");
  } else if (ta.kind === "array" && tb.kind === "array") {
    const len = (arr: IrExpr): IrExpr => ({
      kind: "arrIntrinsic",
      method: "length",
      receiver: arr,
      args: [],
      type: F64,
      loc,
    });
    const pos = (): IrExpr => varRef("pos.0", F64, loc);
    const bump: IrStmt = {
      kind: "assign",
      localId: "pos.0",
      value: { kind: "bin", op: "+", left: pos(), right: numLit(1, loc), type: F64, loc },
      loc,
    };
    locals.push(
      { id: "i.0", name: "i", type: F64, mutable: true },
      { id: "pos.0", name: "pos", type: F64, mutable: true },
    );
    body = [
      bailIf({ kind: "bin", op: "<", left: len(a()), right: len(b()), type: BOOL, loc }),
      { kind: "varDecl", localId: "pos.0", init: numLit(0, loc), loc },
      countedFor(loc, len(b()), (i) => [
        {
          kind: "while",
          cond: not(
            partialEqExpr(
              lowerer,
              { kind: "arrayGet", arr: a(), index: pos(), type: ta.elem, loc },
              { kind: "arrayGet", arr: b(), index: i, type: tb.elem, loc },
              loc,
            ),
          ),
          body: [
            bump,
            // pos > la - lb + i: the rest of b no longer fits in a.
            bailIf({
              kind: "bin",
              op: ">",
              left: pos(),
              right: {
                kind: "bin",
                op: "+",
                left: { kind: "bin", op: "-", left: len(a()), right: len(b()), type: F64, loc },
                right: i,
                type: F64,
                loc,
              },
              type: BOOL,
              loc,
            }),
          ],
          loc,
        },
        bump,
      ]),
      ret(boolLit(true, loc)),
    ];
  } else if (ta.kind === "record" && tb.kind === "record") {
    const shapeA = lowerer.shapes.get(ta.shapeId);
    const shapeB = lowerer.shapes.get(tb.shapeId);
    if (!shapeA || !shapeB)
      throw new InternalCompilerError("partial deep-equal of an unknown shape");
    body = [];
    for (const fb of shapeB.fields) {
      const presentB = lowerer.recordFieldPresent(b(), tb.shapeId, fb.name, loc);
      const fa = shapeA.fields.find((f) => f.name === fb.name);
      const checks: IrStmt[] = [];
      if (!fa) {
        checks.push(ret(boolLit(false, loc)));
      } else {
        const presentA = lowerer.recordFieldPresent(a(), ta.shapeId, fa.name, loc);
        if (presentA.kind !== "boolLit") checks.push(bailIf(not(presentA)));
        checks.push(
          bailIf(
            not(
              partialEqExpr(
                lowerer,
                {
                  kind: "recordGet",
                  obj: a(),
                  shapeId: ta.shapeId,
                  field: fa.name,
                  type: fa.type,
                  loc,
                },
                {
                  kind: "recordGet",
                  obj: b(),
                  shapeId: tb.shapeId,
                  field: fb.name,
                  type: fb.type,
                  loc,
                },
                loc,
              ),
            ),
          ),
        );
      }
      if (presentB.kind === "boolLit") body.push(...checks);
      else body.push({ kind: "if", cond: presentB, then: checks, else_: null, loc });
    }
    body.push(ret(boolLit(true, loc)));
  } else {
    throw new InternalCompilerError(
      `partial deep-equal helper over ${typeKey(ta)} and ${typeKey(tb)}`,
    );
  }
  lowerer.liftedFns.push({
    name,
    params: [
      { localId: "a.0", name: "a", type: ta },
      { localId: "b.0", name: "b", type: tb },
    ],
    returnType: BOOL,
    locals,
    body,
    loc,
  });
  return name;
}

/** The callable-module form: `assert(x)` where the callee identifier IS
 * the assert module binding — a default import (`import assert from
 * "node:assert"`) or the CJS `const assert = require("assert")`. Node's
 * module object is assert.ok itself. A NAMESPACE import binding is not
 * callable in Node (ES namespace objects throw TypeError), so that form
 * fences instead of compiling a crash. Null for non-assert callees. */
export function lowerAssertDirectCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
): IrExpr | null {
  const callee = expr.expression;
  if (!ts.isIdentifier(callee)) return null;
  const module = lowerer.builtinNamespaceModuleOf(callee);
  if (module !== "assert" && module !== "assert/strict") return null;
  const calleeSym = lowerer.checker.getSymbolAtLocation(callee);
  const decl = calleeSym ? calleeSym.declarations[0] : undefined;
  if (decl && ts.isNamespaceImport(decl)) {
    lowerer.unsupported(
      "SC1013",
      expr,
      "calling a module namespace object (Node throws TypeError there — " +
        'use the default import: import assert from "node:assert")',
    );
  }
  return withValueMessage(lowerer, expr, loc, () => lowerAssertOk(lowerer, expr, loc));
}

/** assert(value[, message]) / assert.ok(value[, message]): the truthiness
 * test over any condition-testable type; the generated message carries the
 * call's SOURCE TEXT (Node re-reads the file at runtime — the frontend has
 * the same bytes at compile time). */
function lowerAssertOk(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  requireStatementPosition(lowerer, expr, ts.getTextOfNode(expr.expression));
  if (expr.arguments.nodes.length === 0) {
    // Node's message for a call without arguments.
    const text = "No value argument passed to `assert.ok()`";
    return {
      kind: "seqExpr",
      stmts: [recordOnFailure(lowerer, boolLit(true, loc), null, boolLit(true, loc), "==", loc)],
      result: {
        kind: "libCall",
        fn: "assert.ok",
        args: [boolLit(false, loc), strLit(text, loc), boolLit(true, loc), boolLit(false, loc)],
        type: VOID,
        loc,
      },
      type: VOID,
      loc,
    };
  }
  if (expr.arguments.nodes.length > 2) {
    lowerer.noLowering(
      `${ts.getTextOfNode(expr.expression)} with ${expr.arguments.nodes.length} arguments`,
      expr,
      "the supported forms are assert(value) and assert(value, message)",
    );
  }
  const valueNode = expr.arguments.nodes[0]!;
  const stmts: IrStmt[] = [];
  const lowered = lowerer.lowerExpr(valueNode);
  let value: IrExpr;
  if (isUnitOperandType(lowered.type)) {
    // A unit-typed operand has no standalone value to hold and is falsy by
    // type: it runs for its effects, and the condition is a constant false.
    evaluateUnitOperand(stmts, lowered);
    value = unitOperandValue(lowered.type, loc);
  } else if (lowered.kind === "varRef" && messageMayRunCode(expr.arguments.nodes[1])) {
    // Node reads the value before it evaluates the message, so a message
    // that reassigns the variable (`assert.ok(actual, (actual = true, "m"))`)
    // must not change the verdict or the recorded actual: the value is held
    // in a local of its own rather than read through the variable again.
    const local = lowerer.declareHiddenLocal("%assertOkValue", lowered.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: lowered, loc });
    value = varRef(local.id, lowered.type, loc);
  } else {
    value = stableValue(lowerer, stmts, lowered, "%assertOkValue", loc);
  }
  const pass = stableValue(
    lowerer,
    stmts,
    lowerer.ensureBool(value, valueNode),
    "%assertOkPass",
    loc,
  );
  const msgNode = expr.arguments.nodes[1];
  let msg: IrExpr;
  let generated: IrExpr;
  if (!msgNode || (ts.isIdentifier(msgNode) && msgNode.text === "undefined")) {
    // Node reads the CALLSITE LINE and slices the expression out of it
    // (internal/errors/error_source.js) — a call spanning lines truncates
    // at the first newline, so the compile-time text does too.
    const source = ts.getTextOfNode(expr).split("\n", 1)[0]!;
    const text = `The expression evaluated to a falsy value:\n\n  ${source}\n`;
    msg = { kind: "strLit", value: text, type: STRING, loc };
    generated = boolLit(true, loc);
  } else {
    // Node tests `message == null` at run time: a present value is used as
    // the message (any non-null value, falsy ones included, stringified by
    // the runtime), while null and undefined select the generated message.
    const lowered = lowerMessageArg(lowerer, msgNode, loc, false, true);
    const source = ts.getTextOfNode(expr).split("\n", 1)[0]!;
    const text = `The expression evaluated to a falsy value:\n\n  ${source}\n`;
    msg = {
      kind: "ternary",
      cond: lowered.hasMsg,
      then: lowered.msg,
      else_: { kind: "strLit", value: text, type: STRING, loc },
      type: STRING,
      loc,
    };
    generated = notExpr(lowered.hasMsg, loc);
  }
  // Node evaluates every argument, the message included, before it records
  // the failure's actual, expected and operator: a message that runs an
  // assertion of its own must not leave this one's record stale. A
  // registered (non-string) message is evaluated by withValueMessage, which
  // puts its setup ahead of the record.
  if (valueMessage === null) msg = stableValue(lowerer, stmts, msg, "%assertOkMessage", loc);
  stmts.push(recordOnFailure(lowerer, notExpr(pass, loc), value, boolLit(true, loc), "==", loc));
  const result: IrExpr = {
    kind: "libCall",
    fn: "assert.ok",
    // assert.ok overrides the AssertionError's generatedMessage with its
    // own message == null test, so the runtime must not derive the flag from
    // the message's truthiness.
    args: [pass, msg, generated, boolLit(false, loc)],
    type: VOID,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: VOID, loc };
}

/** The deprecated fail(actual, expected[, message[, operator[, stackStartFn]]]):
 * every argument evaluates in order, then the call reports DEP0094 (once,
 * from the events unit) and throws the runtime's AssertionError. A message
 * that is an Error is thrown itself; a nullish message leaves Node's
 * generated `${inspect(actual)} ${operator} ${inspect(expected)}`. The
 * operator defaults to "!=" for exactly two arguments and "fail" otherwise.
 * `stackStartFn` only picks where Node's stack starts, so it is evaluated
 * and its value dropped. */
function lowerAssertFailDeprecated(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  const args = expr.arguments.nodes;
  const stmts: IrStmt[] = [];
  // Node evaluates each argument once, in order, and the failing error
  // carries the value read then: a later argument that reassigns a local the
  // earlier one named must not change what was recorded. The value is kept in
  // a hidden local of its own even when it is a plain variable reference.
  const snapshot = (value: IrExpr, name: string): IrExpr => {
    if (value.kind !== "varRef") return stableValue(lowerer, stmts, value, name, loc);
    const slot = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: slot.id, init: value, loc });
    return { kind: "varRef", localId: slot.id, type: value.type, loc };
  };
  const boxed = (node: ts.Expression, name: string): IrExpr =>
    snapshot(recordedValue(lowerer, lowerer.lowerExpr(node), loc), name);
  const actual = boxed(args[0]!, "%assertFailActual");
  const expected = boxed(args[1]!, "%assertFailExpected");
  const messageNode = args[2];
  // A message crosses as the value Node reads: an Error is thrown itself,
  // anything else becomes String(value), and a nullish one leaves the
  // runtime's generated text.
  const message: IrExpr =
    messageNode === undefined
      ? dynUndefinedExpr(loc)
      : snapshot(recordedValue(lowerer, lowerer.lowerExpr(messageNode), loc), "%assertFailMessage");
  // Node reads `operator` and falls back to the default when the value is
  // nullish at run time, not only when the argument is the undefined literal.
  const operatorNode = args[3];
  const operator: IrExpr =
    operatorNode !== undefined &&
    !(ts.isIdentifier(operatorNode) && operatorNode.text === "undefined")
      ? snapshot(
          lowerer.coerceToExpected(lowerer.lowerExpr(operatorNode), DYN),
          "%assertFailOperator",
        )
      : dynUndefinedExpr(loc);
  const defaultOperator = lowerer.coerceToExpected(
    strLit(args.length === 2 ? "!=" : "fail", loc),
    DYN,
  );
  const stackStart = args[4];
  if (stackStart !== undefined) {
    stmts.push({ kind: "exprStmt", expr: lowerer.lowerExpr(stackStart), loc });
  }
  stmts.push({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "assert.failDeprecation", args: [], type: VOID, loc },
    loc,
  });
  const result: IrExpr = {
    kind: "libCall",
    fn: "assert.failDeprecated",
    args: [actual, expected, message, operator, defaultOperator],
    type: VOID,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: VOID, loc };
}

/** assert.fail([message]): an unconditional AssertionError — "Failed"
 * when the message is omitted (Node's internal default). Lowers as
 * assert.ok over a false literal. */
function lowerAssertFail(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  requireStatementPosition(lowerer, expr, "assert.fail");
  if (expr.arguments.nodes.length > 1) return lowerAssertFailDeprecated(lowerer, expr, loc);
  let msg: IrExpr;
  let generated: IrExpr;
  const msgNode = expr.arguments.nodes[0];
  const stmts: IrStmt[] = [];
  if (!msgNode || (ts.isIdentifier(msgNode) && msgNode.text === "undefined")) {
    msg = { kind: "strLit", value: "Failed", type: STRING, loc };
    generated = boolLit(true, loc);
  } else {
    // Node's AssertionError sets generatedMessage to !message, so an
    // empty custom message counts as generated. A message that is not a
    // string is read from the hidden local that withValueMessage declares
    // after these statements, so it is used as is.
    const { msg: lowered, hasMsg } = lowerMessageArg(lowerer, msgNode, loc, true);
    if (lowered.kind === "varRef" && hasMsg.kind === "varRef") {
      // A value message: generated when Node reads "Failed" for null or
      // undefined; the runtime sets the flag for a registered value.
      msg = lowered;
      generated = { kind: "unary", op: "!", operand: hasMsg, type: BOOL, loc };
    } else {
      msg = stableValue(lowerer, stmts, lowered, "%assertFailMessage", loc);
      generated = {
        kind: "strEq",
        negated: false,
        left: msg,
        right: strLit("", loc),
        type: BOOL,
        loc,
      };
    }
  }
  const falseLit: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
  stmts.push(recordOnFailure(lowerer, boolLit(true, loc), null, null, "fail", loc));
  const result: IrExpr = {
    kind: "libCall",
    fn: "assert.ok",
    args: [falseLit, msg, generated, boolLit(true, loc)],
    type: VOID,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: VOID, loc };
}

/** The equality quartet. Scalars (number/string/boolean) compare with
 * Object.is in the runtime (strictEqual and deepStrictEqual agree there —
 * Node's own rule) and generate Node's exact messages; composite
 * deepStrictEqual synthesizes the per-type structural comparison. Objects
 * under strictEqual (reference equality), mixed static types, and unions
 * fence — honestly, never a miscompare. */
function lowerAssertEqual(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  negated: boolean,
  deep: boolean,
): IrExpr {
  const surface = `assert.${deep ? (negated ? "notDeepStrictEqual" : "deepStrictEqual") : negated ? "notStrictEqual" : "strictEqual"}`;
  requireStatementPosition(lowerer, expr, surface);
  if (expr.arguments.nodes.length < 2 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(`${surface} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  const aNode = expr.arguments.nodes[0]!;
  const bNode = expr.arguments.nodes[1]!;
  const { a, b } = lowerComparedOperands(lowerer, aNode, bNode, loc);
  const { msg, hasMsg } = lowerMessageArg(lowerer, expr.arguments.nodes[2], loc);
  // An Assert instance with skipPrototype: Node compares own properties
  // without the prototype check, so operands of different static types (two
  // classes, a class and a record) can be equal. They compare as
  // checked-dynamic values, and so do class instances, which have no typed
  // deep comparison; the runtime walk skips the prototype check for the
  // call (assert-instances.ts). Other same-typed operands keep their typed
  // comparison.
  const skipPrototype = deep && lowerer.assertCallOptions?.skipPrototype === true;
  if (
    skipPrototype &&
    a.type.kind !== "dyn" &&
    b.type.kind !== "dyn" &&
    (!typeEquals(a.type, b.type) || deepUnsupportedReason(lowerer, a.type, new Set()) !== null)
  ) {
    const box = (e: IrExpr, node: ts.Expression): IrExpr => {
      if (
        e.kind !== "unitLit" &&
        (!lowerer.dynConvertible(e.type) ||
          typeReachesCycle(lowerer, e.type) ||
          typeReachesFunction(lowerer, e.type))
      ) {
        lowerer.noLowering(
          `${surface} with skipPrototype of '${lowerer.fmt(a.type)}' and '${lowerer.fmt(b.type)}' values`,
          node,
          "operands of different static types compare as checked-dynamic values, which this operand does not convert to",
        );
      }
      return { kind: "dynFrom", value: e, type: DYN, loc: e.loc };
    };
    return {
      kind: "libCall",
      fn: "assert.eqDyn",
      args: [box(a, aNode), box(b, bNode), boolLit(negated, loc), boolLit(true, loc), msg, hasMsg],
      type: VOID,
      loc,
    };
  }

  // CHECKED-DYNAMIC operands (dyn-vs-dyn, dyn-vs-static): both sides
  // cross into the checked-dynamic tree and one runtime entry answers the whole quartet —
  // SameValue for the strict pair (boxed-closure identity for
  // functions), the structural dyn walk for the deep pair, with
  // assertion_error.js's generated messages (scalar forms byte-exact;
  // composites render compact:false/sorted through the checked-dynamic tree). The static
  // side boxes only when the conversion is HONEST for the operator:
  // scalars and unit literals always; boxable functions (the closure
  // crosses by identity); JSON-safe composites under the deep pair only.
  // Under strictEqual a composite fences instead: crossing the unknown
  // boundary COPIES, so a strict compare against a static composite
  // would answer false where Node can answer true (the value's own
  // earlier crossing) — a miscompare, never lowered. Bytes fence both
  // ways (the dyn copy cannot carry the Buffer/Uint8Array brand the
  // checker type knows); everything non-convertible keeps the fence too.
  // A class instance crosses as a reference to the instance itself, so
  // strict compares are honest reference equality, between two instances
  // too (assert.strictEqual(e, e.setMaxListeners(1))).
  const instanceType = (t: IrType): boolean =>
    isDynTypedRefType(t) && !lowerer.isSubclassOf(t.className, "%Error");
  // Two error values (any Error subclass) cross into the checked-dynamic
  // tree's error encoding under the deep pair: Node compares errors by
  // name, message, cause and errors, which the runtime's error arm answers,
  // while a class instance has no static per-type deep comparison.
  const errorType = (t: IrType): boolean =>
    t.kind === "object" &&
    (t.className === "%Error" || lowerer.isSubclassOf(t.className, "%Error"));
  const errorPair = deep && errorType(a.type) && errorType(b.type);
  const instance = (e: IrExpr): boolean =>
    !deep &&
    (instanceType(e.type) ||
      (e.type.kind === "union" &&
        (lowerer.unions
          .get(e.type.unionId)
          ?.arms.every((arm) => instanceType(arm) || isUnitType(arm)) ??
          false))) &&
    lowerer.dynConvertible(e.type);
  // A union under the strict pair, against a side that holds only
  // primitives, null or undefined: both sides cross into the checked-dynamic
  // tree. A composite arm crosses as a copy, which is honest here because
  // no primitive is SameValue to an object; its failure message renders the
  // copy as Node renders the value.
  const primitive = (t: IrType): boolean =>
    t.kind === "f64" ||
    t.kind === "string" ||
    t.kind === "bool" ||
    t.kind === "bigint" ||
    isUnitType(t) ||
    (t.kind === "union" && (lowerer.unions.get(t.unionId)?.arms.every(primitive) ?? false));
  const convertibleArms = (t: IrType): boolean =>
    t.kind === "union" &&
    lowerer.dynConvertible(t) &&
    !typeReachesCycle(lowerer, t) &&
    !typeReachesFunction(lowerer, t) &&
    (lowerer.unions.get(t.unionId)?.arms.every((arm) => arm.kind !== "bytes") ?? false);
  // Unions whose arms cannot cross (a nullable stream handle) keep the
  // paths below.
  const unionAgainstPrimitive =
    !deep &&
    ((convertibleArms(a.type) && primitive(b.type)) ||
      (convertibleArms(b.type) && primitive(a.type)));
  // A nullable number, string or boolean (`number | null`) against a
  // scalar or null/undefined: under the strict pair each arm crosses by
  // value, so the checked-dynamic SameValue compare answers, and renders
  // its failure message, as Node does.
  const strictArm = (t: IrType): boolean =>
    t.kind === "f64" || t.kind === "string" || t.kind === "bool" || isUnitType(t);
  const strictOperand = (e: IrExpr): boolean =>
    !deep &&
    (e.kind === "unitLit" ||
      strictArm(e.type) ||
      (e.type.kind === "union" &&
        (lowerer.unions.get(e.type.unionId)?.arms.every(strictArm) ?? false))) &&
    lowerer.dynConvertible(e.type);
  const nullable = (e: IrExpr): boolean => e.type.kind === "union" || isUnitType(e.type);
  const strictNullable = (nullable(a) || nullable(b)) && strictOperand(a) && strictOperand(b);
  if (!deep) {
    const nullableStrict = lowerStrictNullable(
      lowerer,
      a,
      b,
      aNode,
      bNode,
      negated,
      msg,
      hasMsg,
      loc,
    );
    if (nullableStrict !== null) return nullableStrict;
  }
  if (
    a.type.kind === "dyn" ||
    b.type.kind === "dyn" ||
    a.type.kind === "moduleNs" ||
    b.type.kind === "moduleNs" ||
    (instance(a) && instance(b)) ||
    errorPair ||
    unionAgainstPrimitive ||
    strictNullable
  ) {
    const box = (e: IrExpr, node: ts.Expression): IrExpr => {
      if (e.type.kind === "dyn") return e;
      if (isUnitOperandType(e.type)) return boxUnitOperand(e);
      // A builtin module namespace crosses as its module object, whose
      // identity is the module's (`assert.strictEqual(path, path.posix)`).
      if (e.type.kind === "moduleNs") {
        const value = lowerer.coerceToExpected(e, DYN);
        if (value.type.kind === "dyn") return value;
      }
      const k = e.type.kind;
      const ok =
        e.kind === "unitLit" ||
        (unionAgainstPrimitive && convertibleArms(e.type)) ||
        // Scalars, and unions of scalars and units, cross by value.
        primitive(e.type) ||
        (k === "func" && lowerer.dynConvertible(e.type)) ||
        // Runtime handles cross by REFERENCE (identity preserved), so the
        // strict compare is honest: assert.strictEqual(this, server) —
        // the ambient-receiver suite shape. The runtime's deep arm
        // answers same-handle only (its documented stance).
        DYN_HANDLE_KINDS.has(k) ||
        // %Error crosses as the checked-dynamic tree's error encoding ({%error, name,
        // message, code?}) through scr_dyn_from_error's IDENTITY CACHE —
        // one error instance is ONE dyn node however it crosses. Strict
        // compares are therefore honest reference equality (a trace
        // context's stamped .error, a caught dyn, and the static error's
        // own boxing are the same node exactly when Node's objects are the
        // same). The deep walk compares the retained error data without
        // re-encoding and losing identity (SEMANTICS.md).
        (k === "object" && e.type.kind === "object" && errorType(e.type)) ||
        instance(e) ||
        strictOperand(e) ||
        // A symbol crosses as itself, so strict compares are identity.
        (!deep && k === "symbol") ||
        (deep && k !== "bytes" && k !== "object" && lowerer.dynConvertible(e.type)) ||
        // A typed array whose constructor the static type names crosses
        // with its Buffer-or-Uint8Array brand, which the runtime's deep
        // walk compares as Node compares prototypes.
        (deep && k === "bytes" && bytesBrandOf(lowerer, node) !== null) ||
        // Under skipPrototype the prototype a class instance or Buffer
        // brand would carry is not compared.
        (skipPrototype && lowerer.dynConvertible(e.type));
      if (!ok) {
        const hint =
          !deep && (k === "record" || k === "array" || k === "map" || k === "set" || k === "union")
            ? "strictEqual on objects is reference equality, which does not survive the unknown boundary (values copy when they cross) — deepStrictEqual compares structure, or narrow the unknown side first"
            : k === "bytes"
              ? "Node compares prototypes (a Buffer is never deep-equal to a plain Uint8Array), and the static type here does not name the typed array's constructor — annotate it (Buffer, Uint8Array, ...)"
              : "the static side must convert into the checked-dynamic tree (numbers, strings, booleans, null/undefined, boxable functions, or JSON-safe structures under the deep forms) — narrow the unknown side instead";
        lowerer.noLowering(
          `${surface} of 'unknown' and '${lowerer.fmt(e.type)}' values`,
          node,
          hint,
        );
      }
      // A boxed closure takes its best-effort JS name from the source
      // node (the coerceInto convention) — the failure message renders
      // [Function: name] like Node.
      const fnName = k === "func" ? jsFuncNameOf(node, lowerer) : null;
      return {
        kind: "dynFrom",
        value: e,
        ...(fnName !== null ? { fnName } : {}),
        type: DYN,
        loc: e.loc,
      };
    };
    return {
      kind: "libCall",
      fn: "assert.eqDyn",
      args: [box(a, aNode), box(b, bNode), boolLit(negated, loc), boolLit(deep, loc), msg, hasMsg],
      type: VOID,
      loc,
    };
  }
  const scalarFn =
    a.type.kind === b.type.kind
      ? a.type.kind === "f64"
        ? ("assert.eqF64" as const)
        : a.type.kind === "bigint"
          ? ("assert.eqBigInt" as const)
          : a.type.kind === "string"
            ? ("assert.eqStr" as const)
            : a.type.kind === "bool"
              ? ("assert.eqBool" as const)
              : a.type.kind === "symbol"
                ? // Symbols are primitives under SameValue: strictEqual IS
                  // deepStrictEqual (pointer identity), with v24's
                  // "Symbol(desc)" stacked-diff messages.
                  ("assert.eqSym" as const)
                : null
      : null;
  if (scalarFn) {
    return {
      kind: "libCall",
      fn: scalarFn,
      args: [a, b, boolLit(negated, loc), boolLit(deep, loc), msg, hasMsg],
      type: VOID,
      loc,
    };
  }
  // Typed arrays / Buffers, both sides one static bytes type. strictEqual
  // is reference identity (Object.is on objects — the runtime value IS its
  // pointer); deepStrictEqual is brand + content: Node compares prototypes
  // first (Buffer.from([1]) is never deep-equal to new Uint8Array([1])),
  // and the brand lives in each argument's own checker type (the
  // lower-inspect precedent: the runtime representation is one ScrBytes
  // either way). A checker brand this code cannot classify fences — never
  // a miscompare. The one accepted approximation: a bytes value reaching
  // the call through a binding whose DECLARED constructor differs from the
  // value's runtime one compares by the declared brand (SEMANTICS.md).
  if (a.type.kind === "bytes" && typeEquals(a.type, b.type)) {
    const brandA = bytesBrandOf(lowerer, expr.arguments.nodes[0]!);
    const brandB = bytesBrandOf(lowerer, expr.arguments.nodes[1]!);
    if (!deep) {
      // Brands shape only the failure HEADER (same-structure vs
      // reference-equal expectation); an unclassifiable side defers to the
      // content probe.
      const brandsEq = boolLit(brandA === null || brandB === null || brandA === brandB, loc);
      return {
        kind: "libCall",
        fn: "assert.refEqBytes",
        args: [a, b, boolLit(negated, loc), brandsEq, msg, hasMsg],
        type: VOID,
        loc,
      };
    }
    if (!skipPrototype && (brandA === null || brandB === null)) {
      lowerer.noLowering(
        `${surface} of typed-array values whose constructor is not in the static type`,
        brandA === null ? expr.arguments.nodes[0]! : expr.arguments.nodes[1]!,
        "Node's deep equality compares prototypes (a Buffer is never deep-equal to a plain Uint8Array) — annotate the value so its constructor is visible",
      );
    }
    // The brand is the prototype; skipPrototype ignores it.
    const sameBrand = skipPrototype || brandA === brandB;
    return strictDeepCheck(
      lowerer,
      expr.arguments.nodes[2],
      a,
      b,
      msg,
      (x, y, message) =>
        deepCheckCall(
          lowerer,
          x,
          y,
          `bytes:${sameBrand}`,
          (p, q) => ({
            kind: "libCall",
            fn: "assert.bytesDeepEq",
            args: [p, q, boolLit(sameBrand, loc)],
            type: BOOL,
            loc,
          }),
          negated,
          message,
          hasMsg,
          loc,
        ),
      loc,
    );
  }
  // Function values (ANY two static signatures — a tuple-typed
  // listeners() element against a prefix-declared handler): strictEqual
  // is reference identity (functions are objects to Object.is), Node's
  // object-comparison headers. The deep forms fall through to the generic
  // deep path below — deep equality over functions IS reference identity
  // (same-typed there; the per-type helper carries it).
  if (!deep && a.type.kind === "func" && b.type.kind === "func") {
    return {
      kind: "libCall",
      fn: "assert.refEqFn",
      args: [a, b, boolLit(negated, loc), msg, hasMsg],
      type: VOID,
      loc,
    };
  }
  // notStrictEqual of a nullable value whose other arms do not convert
  // (`child.stdin`, a stream or null) against null or undefined fails only
  // when the value is that unit, and the failure message renders only the
  // unit. The value's tag test stands in for it: the unit when it matches,
  // `false` otherwise, which the unit never equals. A union without that
  // unit arm never equals it.
  if (!deep && negated) {
    const unitSide = isUnitType(a.type) ? a : isUnitType(b.type) ? b : null;
    const other = unitSide === a ? b : a;
    if (unitSide !== null && other.type.kind === "union") {
      const tag = lowerer.armTag(other.type.unionId, unitSide.type);
      const unit = unitSide.type.kind === "nullT" ? "null" : "undefined";
      const unequal: IrExpr = { kind: "dynFrom", value: boolLit(false, loc), type: DYN, loc };
      const tested: IrExpr =
        tag < 0
          ? {
              kind: "seqExpr",
              stmts: [{ kind: "exprStmt", expr: other, loc }],
              result: unequal,
              type: DYN,
              loc,
            }
          : {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId: other.type.unionId,
                tag,
                negated: false,
                value: other,
                type: BOOL,
                loc,
              },
              then: {
                kind: "dynFrom",
                value: { kind: "unitLit", unit, type: unitSide.type, loc },
                type: DYN,
                loc,
              },
              else_: unequal,
              type: DYN,
              loc,
            };
      const unitDyn: IrExpr = { kind: "dynFrom", value: unitSide, type: DYN, loc: unitSide.loc };
      return {
        kind: "libCall",
        fn: "assert.eqDyn",
        args: [
          unitSide === a ? unitDyn : tested,
          unitSide === a ? tested : unitDyn,
          boolLit(true, loc),
          boolLit(false, loc),
          msg,
          hasMsg,
        ],
        type: VOID,
        loc,
      };
    }
  }
  // Scalars and unions of scalars and units of different static types (a
  // `string | undefined` result against a string): both cross by value, so
  // SameValue over the two checked-dynamic values is the strict compare.
  if (!deep && primitive(a.type) && primitive(b.type)) {
    return {
      kind: "libCall",
      fn: "assert.eqDyn",
      args: [
        { kind: "dynFrom", value: a, type: DYN, loc: a.loc },
        { kind: "dynFrom", value: b, type: DYN, loc: b.loc },
        boolLit(negated, loc),
        boolLit(false, loc),
        msg,
        hasMsg,
      ],
      type: VOID,
      loc,
    };
  }
  if (!deep) {
    const hint =
      a.type.kind === "union" || b.type.kind === "union"
        ? `union-typed comparisons need one arm (${NARROW_FIRST})`
        : a.type.kind !== b.type.kind
          ? "both sides must share one static scalar type (number, string, or boolean)"
          : "strictEqual on objects is reference equality — deepStrictEqual compares structure";
    lowerer.noLowering(
      `${surface} of '${lowerer.fmt(a.type)}' and '${lowerer.fmt(b.type)}' values`,
      expr,
      hint,
    );
  }
  // Deep equality: identical static types, structurally comparable.
  if (!typeEquals(a.type, b.type)) {
    lowerer.noLowering(
      `${surface} of '${lowerer.fmt(a.type)}' and '${lowerer.fmt(b.type)}' values`,
      expr,
      "deep equality lowers when both sides have the SAME static type — annotate or narrow one side",
    );
  }
  if (isUnitOperandType(a.type)) {
    // undefined vs undefined / null vs null: trivially deep-equal. Both
    // arguments still run first, left to right: a void-typed call, a
    // `void` operator or a comma expression has effects Node performs
    // before the verdict.
    const stmts: IrStmt[] = [];
    evaluateUnitOperand(stmts, a);
    evaluateUnitOperand(stmts, b);
    // The negated form always fails. Crossing the operands as checked-dynamic
    // undefineds makes the runtime record actual, expected and operator and
    // render Node's "not to be strictly deep-equal to:\n\n<unit>" message;
    // the passing form needs neither, so it keeps the bare verdict.
    const verdict: IrExpr = negated
      ? {
          kind: "libCall",
          fn: "assert.eqDyn",
          args: [
            unitDynOf(a.type, loc),
            unitDynOf(b.type, loc),
            boolLit(true, loc),
            boolLit(true, loc),
            msg,
            hasMsg,
          ],
          type: VOID,
          loc,
        }
      : {
          kind: "libCall",
          fn: "assert.deepResult",
          args: [boolLit(true, loc), boolLit(false, loc), msg, hasMsg],
          type: VOID,
          loc,
        };
    return sequenced(stmts, verdict, loc);
  }
  const unsupported = deepUnsupportedReason(lowerer, a.type, new Set());
  if (unsupported !== null) {
    lowerer.noLowering(`${surface} of '${lowerer.fmt(a.type)}' values`, expr, unsupported);
  }
  const helper = deepEqHelper(lowerer, a.type, loc);
  return strictDeepCheck(
    lowerer,
    expr.arguments.nodes[2],
    a,
    b,
    msg,
    (x, y, message) =>
      deepCheckCall(
        lowerer,
        x,
        y,
        "deep",
        (p, q) => ({ kind: "call", callee: helper, args: [p, q], type: BOOL, loc }),
        negated,
        message,
        hasMsg,
        loc,
      ),
    loc,
  );
}

/** `assert.deepResult(%assert.dcheck.<n>(a, b), negated, msg, hasMsg)`.
 * The wrapper returns the verdict and, on failure, records actual and
 * expected. The operands are its parameters, so the call site passes them
 * as temporaries and a passing assertion holds no extra reference. */
function deepCheckCall(
  lowerer: Lowerer,
  a: IrExpr,
  b: IrExpr,
  variant: string,
  verdictOf: (a: IrExpr, b: IrExpr) => IrExpr,
  negated: boolean,
  msg: IrExpr,
  hasMsg: IrExpr,
  loc: SrcLoc,
  mode: "strict" | "loose" | "partial" = "strict",
): IrExpr {
  const key = `assert.dcheck:${variant}:${negated}:${typeKey(a.type)}:${typeKey(b.type)}`;
  let name = lowerer.assertHelpers.get(key);
  if (!name) {
    name = keyedHelperName(lowerer, "%assert.dcheck", key);
    lowerer.assertHelpers.set(key, name);
    const pa = varRef("a.0", a.type, loc);
    const pb = varRef("b.0", b.type, loc);
    const verdict = varRef("v.0", BOOL, loc);
    lowerer.liftedFns.push({
      name,
      params: [
        { localId: "a.0", name: "a", type: a.type },
        { localId: "b.0", name: "b", type: b.type },
      ],
      returnType: BOOL,
      locals: [
        { id: "a.0", name: "a", type: a.type, mutable: false },
        { id: "b.0", name: "b", type: b.type, mutable: false },
        { id: "v.0", name: "verdict", type: BOOL, mutable: false },
      ],
      body: [
        { kind: "varDecl", localId: "v.0", init: verdictOf(pa, pb), loc },
        recordOnFailure(
          lowerer,
          negated ? verdict : notExpr(verdict, loc),
          pa,
          pb,
          mode === "partial"
            ? "partialDeepStrictEqual"
            : mode === "loose"
              ? negated
                ? "notDeepEqual"
                : "deepEqual"
              : negated
                ? "notDeepStrictEqual"
                : "deepStrictEqual",
          loc,
        ),
        { kind: "return", value: verdict, loc },
      ],
      loc,
    });
  }
  return {
    kind: "libCall",
    fn:
      mode === "partial"
        ? "assert.partialDeepResult"
        : mode === "loose"
          ? "assert.looseDeepResult"
          : "assert.deepResult",
    args: [
      { kind: "call", callee: name, args: [a, b], type: BOOL, loc },
      boolLit(negated, loc),
      msg,
      hasMsg,
    ],
    type: VOID,
    loc,
  };
}

/** assert.match / assert.doesNotMatch: the regex test with Node's
 * generated message (regex source + getter-ordered flags, the inspected
 * input). */
function lowerAssertMatch(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  negated: boolean,
): IrExpr {
  const surface = negated ? "assert.doesNotMatch" : "assert.match";
  requireStatementPosition(lowerer, expr, surface);
  if (expr.arguments.nodes.length < 2 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(`${surface} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  const s = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
  const re = lowerExpectedValue(lowerer, expr.arguments.nodes[1]!);
  if (re.type.kind !== "regex") {
    lowerer.noLowering(
      `${surface} with a non-regex pattern`,
      expr.arguments.nodes[1]!,
      "the second argument must be a regular expression",
    );
  }
  const { msg, hasMsg } = lowerMessageArg(lowerer, expr.arguments.nodes[2], loc);
  const neg: IrExpr = { kind: "boolLit", value: negated, type: BOOL, loc };
  return { kind: "libCall", fn: "assert.match", args: [s, re, neg, msg, hasMsg], type: VOID, loc };
}

/* ── assert.throws / assert.rejects / assert.doesNotReject ─────────────── */

/** One key of an expected-error OBJECT shape (Node's expectedException
 * over the static error surface): ids follow scr_assert.c's slot order
 * (0 code, 1 message, 2 name); the value is the lowered string or regex
 * expression, kept in the literal's own property order so argument
 * evaluation stays source-ordered. enameBake is the compile-time
 * "/source/flags" rendering of a regex-LITERAL name value — the
 * missing-exception ` (${expected.name})` detail needs the name's
 * rendering, not a match. */
interface ThrowsShapeKey {
  id: number;
  kind: "str" | "re";
  value: IrExpr;
  enameBake: string | null;
}

/** The classified expected argument of throws/rejects/doesNotThrow/doesNotReject.
 * "message" is Node's string form (the value IS the assertion message);
 * the rest select a synthesized catch body in the interned helper. */
type ThrowsExpected =
  | { form: "bare" }
  | { form: "message"; msg: IrExpr; hasMsg: IrExpr }
  | { form: "class"; className: string; displayName: string }
  | { form: "regex"; value: IrExpr }
  | { form: "predicate"; value: IrExpr }
  | { form: "shape"; keys: ThrowsShapeKey[] }
  // An error-INSTANCE expected (Node compares name, message, and the
  // expected's own enumerable keys with isDeepStrictEqual): the value
  // crosses as a dyn error and the runtime runs the per-key walk
  // (assert.expectsErrDyn). Carried as DYN — a checked-dynamic value
  // passes through, a static %Error boxes (the identity-cached crossing).
  | { form: "errValue"; value: IrExpr };

const SHAPE_KEY_IDS: Record<string, number | undefined> = { code: 0, message: 1, name: 2 };

/** inspect renders regex flags in GETTER order (dgimsuvy), not source
 * order — the same reordering scr_regex.c applies at runtime. */
function regexFlagsGetterOrder(flags: string): string {
  return [..."dgimsuvy"].filter((f) => flags.includes(f)).join("");
}

/** Is `className` the runtime %Error root or a class inside its
 * hierarchy (builtin kinds and user subclasses alike)? */
function inErrorHierarchy(lowerer: Lowerer, className: string): boolean {
  if (className === "%Error" || RUNTIME_ERROR_CLASSES.has(className)) return true;
  for (let c = lowerer.classes.get(className)?.base ?? null; c; c = c.base) {
    if (c.def.name === "%Error") return true;
  }
  return false;
}

/** An expected string or regex: a value JavaScript stores checked-dynamic
 * (an object literal's field, an untyped binding) converts to the string
 * or regex its checker type names, so the comparison takes that arm. */
function lowerExpectedValue(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const value = lowerer.lowerExpr(node);
  if (value.type.kind !== "dyn") return value;
  const expected = lowerer.mapTypeOf(lowerer.typeOf(node));
  return expected?.kind === "string" || expected?.kind === "regex"
    ? lowerer.coerceToExpected(value, expected)
    : value;
}

/** Classify the expected argument: string → message, regex value → the
 * regex test over String(error), an error-class identifier → instanceof,
 * an object LITERAL over name/message/code (string or regex values) →
 * the per-key shape comparison. Anything else fences honestly. */
function classifyThrowsExpected(
  lowerer: Lowerer,
  surface: string,
  node: ts.Expression,
  loc: SrcLoc,
): ThrowsExpected {
  const expectedT = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (expectedT?.kind === "string") {
    const m = lowerMessageArg(lowerer, node, loc);
    return { form: "message", msg: m.msg, hasMsg: m.hasMsg };
  }
  if (expectedT?.kind === "regex") {
    return { form: "regex", value: lowerExpectedValue(lowerer, node) };
  }
  const sym = ts.isIdentifier(node) ? lowerer.resolveValueSymbol(node) : null;
  const info =
    (sym && lowerer.builtinErrorInfoOf(sym)) ?? (sym && lowerer.classBySymbol.get(sym)) ?? null;
  // A rebindable decorated name: the runtime expectation is the decoration
  // result's interval, not the declaration's — no static class check.
  if (info?.classDecorators?.valueGlobalId !== undefined) {
    lowerer.unsupported(
      "SC1090",
      node,
      "assert.throws/rejects against a decorated class whose decorators may replace it",
    );
  }
  if (info && lowerer.inHierarchy(info)) {
    const rec = RUNTIME_ERROR_CLASSES.get(info.def.name);
    return {
      form: "class",
      className: info.def.name,
      displayName: rec ? rec.lib : info.def.name.replace(/^%/, ""),
    };
  }
  if (expectedT?.kind === "func") {
    const value = lowerer.lowerExpr(node);
    // An untyped value there (a dynamic-tier function's result) is checked
    // at run time like any untyped expected value.
    if (value.type.kind === "jsval" || value.type.kind === "dyn") {
      const boxed = lowerer.coerceToExpected(value, DYN);
      if (boxed.type.kind === "dyn") return { form: "errValue", value: boxed };
    }
    // A JavaScript function accepts any argument; a typed one must take
    // unknown values (the caught value need not be an Error).
    if (
      value.type.kind === "func" &&
      (value.type.params.every((param) => param.kind === "dyn") ||
        isJsSourceFile(ts.getSourceFileOfNode(node))) &&
      lowerer.dynConvertible(value.type)
    ) {
      // The boxed function carries its source name (Node's message names
      // a named validation function).
      const fnName = jsFuncNameOf(node, lowerer);
      return {
        form: "predicate",
        value: { kind: "dynFrom", value, ...(fnName !== null ? { fnName } : {}), type: DYN, loc },
      };
    }
    lowerer.noLowering(
      `${surface} with this validation callback`,
      node,
      "use a callback accepting an unknown value, or a zero-parameter callback; its result is compared with true",
    );
  }
  let obj: ts.Expression = node;
  while (ts.isParenthesizedExpression(obj)) obj = obj.expression;
  if (ts.isObjectLiteralExpression(obj)) {
    if (obj.properties.nodes.length === 0) {
      lowerer.noLowering(
        `${surface} with an empty expected object`,
        obj,
        "Node rejects this (the error 'may not be an empty object') — name at least one of name/message/code",
      );
    }
    // Duplicate keys keep the LAST value (JS object-literal semantics);
    // property order is preserved for argument evaluation.
    const byId = new Map<number, ThrowsShapeKey>();
    for (const prop of obj.properties.nodes) {
      const named =
        ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) ? prop : null;
      if (!named || !(ts.isIdentifier(named.name) || ts.isStringLiteral(named.name))) {
        lowerer.noLowering(
          `${surface} with this expected-object property form`,
          prop,
          "plain `key: value` properties are the lowered form",
        );
      }
      const keyName = named.name.text;
      const id = own(SHAPE_KEY_IDS, keyName);
      if (id === undefined) {
        lowerer.noLowering(
          `${surface} comparing the '${keyName}' property of the thrown error`,
          prop,
          "the static error surface carries name, message, and code — compare other properties in a catch block",
        );
      }
      const valueNode = ts.isPropertyAssignment(named) ? named.initializer : named.name;
      const value = lowerExpectedValue(lowerer, valueNode);
      if (value.type.kind === "string") {
        byId.set(id, { id, kind: "str", value, enameBake: null });
      } else if (value.type.kind === "regex") {
        let bake: string | null = null;
        if (ts.isRegularExpressionLiteral(valueNode)) {
          const text = valueNode.text;
          const cut = text.lastIndexOf("/");
          bake = `/${text.slice(1, cut)}/${regexFlagsGetterOrder(text.slice(cut + 1))}`;
        }
        byId.set(id, { id, kind: "re", value, enameBake: bake });
      } else {
        lowerer.noLowering(
          `${surface} expected-object values of type '${lowerer.fmt(value.type)}'`,
          valueNode,
          "string and regular-expression values are the lowered comparisons",
        );
      }
    }
    return { form: "shape", keys: [...byId.values()] };
  }
  // An error INSTANCE (`assert.rejects(p, expectedError)` — the
  // tracingChannel suite's shape): the value crosses as a dyn error and
  // the runtime compares per Node's expectsError key walk. A
  // checked-dynamic expected rides directly; a static Error or subclass
  // instance boxes.
  // An untyped JavaScript value (a parameter) too: a function there is
  // checked at run time (assertThrowsHelper).
  if (expectedT?.kind === "dyn" || expectedT === null) {
    const value = lowerer.lowerExpr(node);
    if (value.type.kind === "dyn") return { form: "errValue", value };
  }
  if (
    expectedT?.kind === "object" &&
    (expectedT.className === "%Error" || lowerer.isSubclassOf(expectedT.className, "%Error"))
  ) {
    const value = lowerer.lowerExpr(node);
    if (value.type.kind === "object") {
      return { form: "errValue", value: { kind: "dynFrom", value, type: DYN, loc } };
    }
  }
  // A plain expected object held in a VARIABLE (`const oor = { code: ... };
  // assert.throws(fn, oor)` — the suite's shared expectation records): the
  // same runtime key walk as an error instance — Node's expectsError reads
  // the expected's own keys only, so a convertible record crosses as its
  // dyn object. Records carrying regex members are not convertible and
  // keep the fence (the runtime walk would deep-compare, not test).
  if (expectedT?.kind === "record" && lowerer.dynConvertible(expectedT)) {
    const value = lowerer.lowerExpr(node);
    // JS-lane locals holding object literals lower to dyn already; a
    // typed record crosses through dynFrom.
    if (value.type.kind === "dyn") return { form: "errValue", value };
    if (typeEquals(value.type, expectedT)) {
      return { form: "errValue", value: { kind: "dynFrom", value, type: DYN, loc } };
    }
  }
  lowerer.noLowering(
    `${surface} with this expected-error shape`,
    node,
    "an error CLASS (Error/TypeError/... or a class extending them), an error instance, a message string, " +
      "a regular expression, or an object literal over name/message/code are the lowered forms",
  );
}

/** assert.throws(fn[, expected][, message]): the zero-parameter callback
 * runs inside a synthesized try/catch helper. Bare form: any throw
 * passes, a normal return throws "Missing expected exception." — a
 * STRING second argument is Node's message form. An error-CLASS second
 * argument checks `instanceof` (a non-matching Error throws Node's
 * mismatch AssertionError); a REGEX tests String(error); an object
 * LITERAL compares its name/message/code keys (strings deep, regex
 * values by test) with Node's byte-exact Comparison-diff message. A
 * non-Error thrown value under any expectation propagates
 * (SEMANTICS.md 104 — Node builds an AssertionError from its
 * inspection). */
function lowerAssertThrows(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  doesNot = false,
): IrExpr {
  const surface = doesNot ? "assert.doesNotThrow" : "assert.throws";
  requireStatementPosition(lowerer, expr, surface);
  if (expr.arguments.nodes.length < 1 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(
      `${surface} with ${expr.arguments.nodes.length} arguments`,
      expr,
      `the supported forms are ${surface}(fn), ${surface}(fn, expected), and ${surface}(fn, expected, message)`,
    );
  }
  const fn = lowerer.lowerExpr(expr.arguments.nodes[0]!);
  if (fn.type.kind !== "func" || fn.type.params.length !== 0) {
    lowerer.noLowering(
      `${surface} with this callback shape`,
      expr.arguments.nodes[0]!,
      "the callback must be a zero-parameter function",
    );
  }
  const { expected, msg, hasMsg } = throwsArguments(lowerer, surface, expr, loc);
  if (doesNot) refuseNoErrorShape(lowerer, surface, expr, expected);
  const helper = assertThrowsHelper(
    lowerer,
    doesNot ? "dnt" : "throws",
    fn.type,
    false,
    expected,
    loc,
  );
  if (doesNot) return noErrorCall(lowerer, helper, fn, expected, msg, hasMsg, VOID, loc);
  return {
    kind: "call",
    callee: helper,
    args: [fn, msg, hasMsg, ...expectedArgs(expected)],
    type: VOID,
    loc,
  };
}

/** assert.rejects / assert.doesNotReject: the async twins. The first
 * argument is a zero-parameter promise-returning function (an async
 * function value — a synchronous throw from a non-async one propagates
 * RAW through the helper's own promise, Node's waitForActual) or a
 * promise value. The call answers Promise<void>: `await` it like Node;
 * an un-awaited failing call enters the unhandled-rejection ledger,
 * also like Node. rejects shares assert.throws's expected forms;
 * doesNotReject rethrows a NON-matching rejection and throws Node's
 * "Got unwanted rejection" AssertionError on a match (regex
 * expectations fence — the runtime predicate is throw-shaped). */
function lowerAssertRejects(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  doesNot: boolean,
): IrExpr {
  const surface = doesNot ? "assert.doesNotReject" : "assert.rejects";
  if (expr.arguments.nodes.length < 1 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(
      `${surface} with ${expr.arguments.nodes.length} arguments`,
      expr,
      `the supported forms are ${doesNot ? "doesNotReject" : "rejects"}(fn), (fn, expected), and (fn, expected, message)`,
    );
  }
  const recv = lowerer.lowerExpr(expr.arguments.nodes[0]!);
  const recvIsPromise = recv.type.kind === "promise";
  if (
    !recvIsPromise &&
    (recv.type.kind !== "func" || recv.type.params.length !== 0 || recv.type.ret.kind !== "promise")
  ) {
    lowerer.noLowering(
      `${surface} with this first argument`,
      expr.arguments.nodes[0]!,
      "an async (promise-returning) zero-parameter function or a promise are the lowered forms " +
        "(a bare thenable — an object with a then method — has no lowering: wrap it, e.g. Promise.resolve().then(() => thenable))",
    );
  }
  const { expected, msg, hasMsg } = throwsArguments(lowerer, surface, expr, loc);
  if (doesNot) refuseNoErrorShape(lowerer, surface, expr, expected);
  const helper = assertThrowsHelper(
    lowerer,
    doesNot ? "dnr" : "rejects",
    recv.type,
    recvIsPromise,
    expected,
    loc,
  );
  if (doesNot)
    return noErrorCall(
      lowerer,
      helper,
      recv,
      expected,
      msg,
      hasMsg,
      { kind: "promise", inner: VOID },
      loc,
    );
  return {
    kind: "call",
    callee: helper,
    args: [recv, msg, hasMsg, ...expectedArgs(expected)],
    type: { kind: "promise", inner: VOID },
    loc,
  };
}

/** Preserve source argument order despite the helper's ABI grouping the
 * message before the matcher. The callback runs only after all arguments. */
function noErrorCall(
  lowerer: Lowerer,
  helper: string,
  receiver: IrExpr,
  expected: ThrowsExpected,
  msg: IrExpr,
  hasMsg: IrExpr,
  type: IrType,
  loc: SrcLoc,
): IrExpr {
  const stmts: IrStmt[] = [];
  const save = (value: IrExpr, label: string): IrExpr => {
    const local = lowerer.declareHiddenLocal(label, value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, value.type, loc);
  };
  const recv = save(receiver, "%assertNoErrorReceiver");
  const matchers = expectedArgs(expected).map((value) => save(value, "%assertNoErrorExpected"));
  return {
    kind: "seqExpr",
    stmts,
    result: { kind: "call", callee: helper, args: [recv, msg, hasMsg, ...matchers], type, loc },
    type,
    loc,
  };
}

function refuseNoErrorShape(
  lowerer: Lowerer,
  surface: string,
  expr: ts.CallExpression,
  expected: ThrowsExpected,
): void {
  if (expected.form === "shape" || expected.form === "errValue") {
    // Node itself rejects this form (ERR_INVALID_ARG_TYPE: "expected"
    // must be a function or RegExp) — the fence is the compile-time
    // statement of the same rule.
    lowerer.noLowering(
      `${surface} with an object-shape expectation`,
      expr.arguments.nodes[1]!,
      "Node rejects this form when the callback fails — use a class, a regex, a validation callback, or a bare call",
    );
  }
}

/** The shared expected/message argument split (arguments 2 and 3): a
 * string expected IS the message. Only no-error assertions permit a third
 * argument in this form, evaluating it before ignoring its value. */
function throwsArguments(
  lowerer: Lowerer,
  surface: string,
  expr: ts.CallExpression,
  loc: SrcLoc,
): { expected: ThrowsExpected; msg: IrExpr; hasMsg: IrExpr } {
  const expectedNode = expr.arguments.nodes[1];
  // A literal `undefined` expected counts as omitted (Node reads the
  // message from the THIRD argument in that spelling).
  const expected: ThrowsExpected =
    expectedNode && !(ts.isIdentifier(expectedNode) && expectedNode.text === "undefined")
      ? classifyThrowsExpected(lowerer, surface, expectedNode, loc)
      : { form: "bare" };
  if (expected.form === "message") {
    if (
      expr.arguments.nodes.length === 3 &&
      surface !== "assert.doesNotThrow" &&
      surface !== "assert.doesNotReject"
    ) {
      lowerer.noLowering(
        `${surface} with a string expected argument AND a message`,
        expr.arguments.nodes[2]!,
        "Node rejects this form (the string IS the message) — use an expected shape second",
      );
    }
    if (expr.arguments.nodes[2]) {
      // No-error assertions ignore the third value in the string-second
      // form, while ordinary argument evaluation still runs it once.
      const ignored = lowerer.lowerExpr(expr.arguments.nodes[2]);
      const message = lowerer.declareHiddenLocal("%assertNoErrorMessage", STRING);
      return {
        expected,
        msg: {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: message.id, init: expected.msg, loc },
            { kind: "exprStmt", expr: ignored, loc },
          ],
          result: varRef(message.id, STRING, loc),
          type: STRING,
          loc,
        },
        hasMsg: expected.hasMsg,
      };
    }
    return { expected, msg: expected.msg, hasMsg: expected.hasMsg };
  }
  const { msg, hasMsg } = lowerMessageArg(lowerer, expr.arguments.nodes[2], loc);
  return { expected, msg, hasMsg };
}

/** The extra call-site arguments a form carries into its helper, in the
 * helper's own parameter order. */
function expectedArgs(expected: ThrowsExpected): IrExpr[] {
  if (expected.form === "regex" || expected.form === "predicate") return [expected.value];
  if (expected.form === "shape") return expected.keys.map((k) => k.value);
  if (expected.form === "errValue") return [expected.value];
  return [];
}

/** The interned per-(mode, receiver-type, expected-signature) helper:
 *
 *   %assert.throws.<n>(f, m, hm[, re | k0..kN]) {
 *     try { f(); } catch (e) { <per-form checks> }
 *     <"Missing expected exception" throw>
 *   }
 *
 * rejects/doesNotReject synthesize the ASYNC twin — the callback's
 * promise is created OUTSIDE the try (a sync throw from the callback
 * rejects the helper's own promise raw, Node's waitForActual), then
 * awaited inside it:
 *
 *   async %assert.rejects.<n>(f, m, hm, ...) {
 *     const pr = f();                    // or the promise param itself
 *     try { await pr; } catch (e) { <per-form checks, return> }
 *     <"Missing expected rejection" throw>
 *   }
 *
 * Per-form catch bodies (throws/rejects): bare returns; class returns on
 * instanceof, throws the mismatch AssertionError for other Errors;
 * regex/shape run their runtime checks (which throw on mismatch) and
 * return. doesNotReject inverts: a MATCHING Error throws "Got unwanted
 * rejection", everything else rethrows the original reason. A non-Error
 * thrown value under any expectation propagates (SEMANTICS.md 104). */
function assertThrowsHelper(
  lowerer: Lowerer,
  mode: "throws" | "rejects" | "dnr" | "dnt",
  recvType: IrType,
  recvIsPromise: boolean,
  expected: ThrowsExpected,
  loc: SrcLoc,
): string {
  const sig =
    expected.form === "class"
      ? `class:${expected.className}`
      : expected.form === "regex"
        ? "regex"
        : expected.form === "predicate"
          ? "predicate"
          : expected.form === "shape"
            ? "shape:" + expected.keys.map((k) => `${k.id}${k.kind}:${k.enameBake ?? ""}`).join(",")
            : expected.form === "errValue"
              ? "errval"
              : // The message form carries the ambiguity check its catch body
                // runs, so it cannot share the bare form's helper: whichever
                // call site lowered first would decide the other's body.
                expected.form === "message"
                ? "message"
                : "bare";
  const key = `assert.${mode}:${recvIsPromise ? "p" : "f"}:${typeKey(recvType)}:${sig}`;
  const existing = lowerer.assertHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, `%assert.${mode}`, key);
  lowerer.assertHelpers.set(key, name);

  const caughtRef = (): IrExpr => varRef("e.0", CAUGHT, loc);
  const errT: IrType = { kind: "object", className: "%Error" };
  const narrowed = (): IrExpr => ({ kind: "caughtNarrow", value: caughtRef(), type: errT, loc });
  const isInstance = (className: string): IrExpr => ({
    kind: "caughtTest",
    value: caughtRef(),
    test: "instanceof",
    className,
    type: BOOL,
    loc,
  });
  const lib = (fn: IrLibFn, args: IrExpr[]): IrStmt => ({
    kind: "exprStmt",
    expr: { kind: "libCall", fn, args, type: VOID, loc },
    loc,
  });
  const m = (): IrExpr => varRef("m.0", STRING, loc);
  const hm = (): IrExpr => varRef("hm.0", BOOL, loc);
  const doReturn: IrStmt = { kind: "return", value: null, loc };
  const rethrow: IrStmt = { kind: "rethrow", localId: "e.0", loc };
  const ifStmt = (cond: IrExpr, then: IrStmt[]): IrStmt => ({
    kind: "if",
    cond,
    then,
    else_: null,
    loc,
  });

  const params: { localId: string; name: string; type: IrType }[] = [
    { localId: "f.0", name: recvIsPromise ? "p" : "f", type: recvType },
    { localId: "m.0", name: "m", type: STRING },
    { localId: "hm.0", name: "hm", type: BOOL },
  ];
  const shapeParamIds: string[] = [];
  if (expected.form === "regex") params.push({ localId: "re.0", name: "re", type: REGEX });
  if (expected.form === "predicate")
    params.push({ localId: "predicate.0", name: "predicate", type: DYN });
  if (expected.form === "errValue") params.push({ localId: "ev.0", name: "ev", type: DYN });
  if (expected.form === "shape") {
    expected.keys.forEach((k, i) => {
      const localId = `k${i}.0`;
      shapeParamIds.push(localId);
      params.push({ localId, name: `k${i}`, type: k.kind === "str" ? STRING : REGEX });
    });
  }
  const locals: { id: string; name: string; type: IrType; mutable: boolean }[] = params.map(
    (p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false }),
  );
  locals.push({ id: "e.0", name: "e", type: CAUGHT, mutable: false });

  /** shapeBegin + one slot call per key (never throw; shapeEnd consumes
   * the accumulator). */
  const shapeSlotStmts = (): IrStmt[] => {
    if (expected.form !== "shape") return [];
    const stmts: IrStmt[] = [lib("assert.shapeBegin", [narrowed()])];
    expected.keys.forEach((k, i) => {
      stmts.push(
        lib(k.kind === "str" ? "assert.shapeStr" : "assert.shapeRe", [
          numLit(k.id, loc),
          varRef(shapeParamIds[i]!, k.kind === "str" ? STRING : REGEX, loc),
        ]),
      );
    });
    return stmts;
  };

  // The ` (${expected.name})` detail of the missing-exception message: a
  // class's display name, a shape's name VALUE (its string param, or the
  // compile-time rendering of a regex-literal name); a non-literal regex
  // name drops the detail (a documented sliver).
  const ename = ((): { e: IrExpr; has: boolean } => {
    if (expected.form === "class") return { e: strLit(expected.displayName, loc), has: true };
    if (expected.form === "shape") {
      const i = expected.keys.findIndex((k) => k.id === 2);
      if (i >= 0) {
        const k = expected.keys[i]!;
        if (k.kind === "str") return { e: varRef(shapeParamIds[i]!, STRING, loc), has: true };
        if (k.enameBake !== null) return { e: strLit(k.enameBake, loc), has: true };
      }
    }
    return { e: strLit("", loc), has: false };
  })();

  // expectedException's function branch: a function with a prototype that
  // the caught value is an instance of passes; anything else is called as
  // a validation function, whose result must be true.
  const validateStmts = (fn: IrExpr): IrStmt[] => {
    const actual = (): IrExpr => ({ kind: "caughtToDyn", value: caughtRef(), type: DYN, loc });
    const prototype: IrExpr = {
      kind: "dynKeyGet",
      value: fn,
      key: strLit("prototype", loc),
      optional: true,
      type: DYN,
      loc,
    };
    return [
      ifStmt(
        { kind: "dynTest", test: "undefined", negated: true, value: prototype, type: BOOL, loc },
        [
          ifStmt(
            checkedClassInstanceOf(
              lowerer,
              actual(),
              fn,
              "assert.throws against this native constructor is not supported yet",
              loc,
            ),
            [doReturn],
          ),
        ],
      ),
      lib("assert.throwsValidate", [
        actual(),
        fn,
        strLit(mode === "rejects" ? "rejects" : "throws", loc),
        m(),
        hm(),
      ]),
      doReturn,
    ];
  };

  let catchBody: IrStmt[];
  if (mode === "dnr" || mode === "dnt") {
    const actual = (): IrExpr => ({ kind: "caughtToDyn", value: caughtRef(), type: DYN, loc });
    // Node's actual is the caught value.
    const unwanted = (): IrStmt => ({
      kind: "block",
      body: [
        lib("assert.record", [
          actual(),
          dynUndefinedExpr(loc),
          strLit(mode === "dnr" ? "doesNotReject" : "doesNotThrow", loc),
        ]),
        unwantedCall(),
      ],
      loc,
    });
    const unwantedCall = (): IrStmt =>
      lib("assert.unwantedError", [
        {
          kind: "libCall",
          fn: "util.toUSVString",
          args: [
            {
              kind: "dynKeyGet",
              value: actual(),
              key: strLit("message", loc),
              optional: true,
              type: DYN,
              loc,
            },
          ],
          type: STRING,
          loc,
        },
        boolLit(mode === "dnr", loc),
        m(),
        hm(),
      ]);
    switch (expected.form) {
      case "bare":
      case "message":
        catchBody = [unwanted()];
        break;
      case "class": {
        // Builtin errors can also arrive through checked values (JS
        // callbacks and rejected promises). The identity cache retains
        // their class even when their name is writable.
        const runtimeClass = RUNTIME_ERROR_CLASSES.get(expected.className);
        const matches: IrExpr =
          expected.className === "%Error" || runtimeClass
            ? {
                kind: "libCall",
                fn: "dyn.errInstanceof",
                args: [actual(), numLit(runtimeClass?.kind ?? 0, loc)],
                type: BOOL,
                loc,
              }
            : isInstance(expected.className);
        catchBody = [
          ifStmt(matches, [unwanted()]),
          // Error itself is callable as a validator after instanceof
          // fails; subclasses are excluded by Node's constructor-chain
          // check. Its string conversion can run hooks or throw.
          ...(expected.className === "%Error"
            ? [
                {
                  kind: "exprStmt" as const,
                  expr: {
                    kind: "libCall" as const,
                    fn: "util.toUSVString" as const,
                    args: [actual()],
                    type: STRING,
                    loc,
                  },
                  loc,
                },
              ]
            : []),
          rethrow,
        ];
        break;
      }
      case "regex":
        catchBody = [
          ifStmt(
            {
              kind: "libCall",
              fn: "assert.regexDynTest",
              args: [varRef("re.0", REGEX, loc), actual()],
              type: BOOL,
              loc,
            },
            [unwanted()],
          ),
          rethrow,
        ];
        break;
      case "predicate":
        catchBody = [
          ifStmt(
            {
              kind: "libCall",
              fn: "assert.noErrorPredicate",
              args: [varRef("predicate.0", DYN, loc), actual()],
              type: BOOL,
              loc,
            },
            [unwanted()],
          ),
          rethrow,
        ];
        break;
      default:
        // Node itself rejects shape expectations here (ERR_INVALID_ARG_TYPE)
        // — the call site fences before reaching this helper.
        throw new InternalCompilerError(
          "assert helper: no-error shape forms fence at the call site",
        );
    }
  } else {
    switch (expected.form) {
      case "bare":
        catchBody = [doReturn];
        break;
      case "message":
        // The string is the message here, but Node still refuses the call
        // when the thrown value could also be read as the expectation
        // (expectsError's ambiguity check).
        catchBody = [
          lib("assert.throwsAmbiguous", [
            { kind: "caughtToDyn", value: caughtRef(), type: DYN, loc },
            m(),
          ]),
          doReturn,
        ];
        break;
      case "class":
        catchBody = [
          ifStmt(isInstance(expected.className), [doReturn]),
          ifStmt(isInstance("%Error"), [
            lib("assert.throwsMismatch", [
              strLit(expected.displayName, loc),
              narrowed(),
              m(),
              hm(),
              boolLit(mode === "rejects", loc),
            ]),
          ]),
          // A non-Error thrown value: propagate (SEMANTICS.md 104; the
          // mismatch throw above never falls through — its pending
          // exception unwinds first).
          rethrow,
        ];
        break;
      case "regex":
        catchBody = [
          ifStmt(isInstance("%Error"), [
            lib("assert.throwsRegex", [
              varRef("re.0", REGEX, loc),
              narrowed(),
              m(),
              hm(),
              boolLit(mode === "rejects", loc),
            ]),
            doReturn,
          ]),
          rethrow,
        ];
        break;
      case "shape":
        catchBody = [
          ifStmt(isInstance("%Error"), [
            ...shapeSlotStmts(),
            lib("assert.shapeEnd", [m(), hm(), boolLit(mode === "rejects", loc)]),
            doReturn,
          ]),
          rethrow,
        ];
        break;
      case "errValue":
        // Node's expectsError over an error-instance expected: the
        // caught value crosses as a dyn value (identity-preserving) and
        // the runtime walks the expected's keys — a mismatch throws the
        // deep-equal AssertionError.
        // A function there is a validation function (or an error class
        // value) as in the predicate form.
        catchBody = [
          ifStmt(
            { kind: "dynTest", test: "function", value: varRef("ev.0", DYN, loc), type: BOOL, loc },
            validateStmts(varRef("ev.0", DYN, loc)),
          ),
          lib("assert.expectsErrDyn", [
            { kind: "caughtToDyn", value: caughtRef(), type: DYN, loc },
            varRef("ev.0", DYN, loc),
            m(),
            hm(),
            boolLit(mode === "rejects", loc),
          ]),
          doReturn,
        ];
        break;
      case "predicate":
        catchBody = validateStmts(varRef("predicate.0", DYN, loc));
        break;
    }
  }

  const body: IrStmt[] = [];
  let tryBody: IrStmt[];
  if (mode === "throws" || mode === "dnt") {
    const fnT = recvType as IrType & { kind: "func" };
    tryBody = [
      {
        kind: "exprStmt",
        expr: { kind: "callValue", callee: varRef("f.0", fnT, loc), args: [], type: fnT.ret, loc },
        loc,
      },
    ];
  } else {
    let awaited: IrExpr;
    if (recvIsPromise) {
      awaited = varRef("f.0", recvType, loc);
    } else {
      const fnT = recvType as IrType & { kind: "func" };
      const promT = fnT.ret;
      locals.push({ id: "pr.0", name: "pr", type: promT, mutable: false });
      body.push({
        kind: "varDecl",
        localId: "pr.0",
        init: { kind: "callValue", callee: varRef("f.0", fnT, loc), args: [], type: promT, loc },
        loc,
      });
      awaited = varRef("pr.0", promT, loc);
    }
    const inner = (awaited.type as IrType & { kind: "promise" }).inner;
    tryBody = [
      { kind: "exprStmt", expr: { kind: "awaitExpr", value: awaited, type: inner, loc }, loc },
    ];
  }
  body.push({ kind: "tryCatch", tryBody, catchBody, catchLocalId: "e.0", finallyBody: null, loc });
  if (mode !== "dnr" && mode !== "dnt") {
    body.push(
      lib("assert.throwsNone", [
        boolLit(mode === "rejects", loc),
        ename.e,
        boolLit(ename.has, loc),
        dynUndefinedExpr(loc),
        m(),
        hm(),
      ]),
    );
  }
  body.push(doReturn);

  lowerer.liftedFns.push({
    name,
    params,
    returnType: VOID,
    locals,
    body,
    loc,
    ...(mode === "throws" || mode === "dnt" ? {} : { async: true as const }),
  });
  return name;
}

/* ── assert.ifError ────────────────────────────────────────────────────── */

/** The typed runtime entry for one non-union ifError argument type:
 * "unit" for null/undefined (can never throw — the evaluated expression
 * alone suffices), a libCall name for scalars and %Error-hierarchy
 * objects, null for everything else (the caller fences). */
function ifErrorLibFn(
  lowerer: Lowerer,
  t: IrType,
):
  | "assert.ifErrorErr"
  | "assert.ifErrorF64"
  | "assert.ifErrorStr"
  | "assert.ifErrorBool"
  | "unit"
  | null {
  switch (t.kind) {
    case "undefinedT":
    case "nullT":
    case "void":
      return "unit";
    case "f64":
      return "assert.ifErrorF64";
    case "string":
      return "assert.ifErrorStr";
    case "bool":
      return "assert.ifErrorBool";
    case "object":
      return inErrorHierarchy(lowerer, t.className) ? "assert.ifErrorErr" : null;
    default:
      return null;
  }
}

/** assert.ifError(value): Node throws for ANY value except null and
 * undefined — falsy scalars included — with "ifError got unwanted
 * exception: " + the error's message (its name when the message is
 * empty) or the value's inspection. Unit-typed arguments lower to the
 * evaluated expression alone; scalars and %Error-hierarchy objects
 * throw through the typed runtime entries; unions dispatch per arm in
 * an interned helper. Anything else fences. */
function lowerAssertIfError(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  requireStatementPosition(lowerer, expr, "assert.ifError");
  if (expr.arguments.nodes.length !== 1) {
    lowerer.noLowering(
      `assert.ifError with ${expr.arguments.nodes.length} arguments`,
      expr,
      "the supported form is ifError(value)",
    );
  }
  const argNode = expr.arguments.nodes[0]!;
  const argT = lowerer.mapTypeOf(lowerer.typeOf(argNode));
  // A null or undefined argument can never throw, so the assertion passes
  // quietly, but Node still evaluates the argument, and a unit-typed
  // `check()`, `void` operator or comma expression can carry effects.
  const passQuietly = (value: IrExpr | null): IrExpr => {
    const stmts: IrStmt[] = [];
    if (value !== null) evaluateUnitOperand(stmts, value);
    return sequenced(
      stmts,
      {
        kind: "libCall",
        fn: "assert.ok",
        args: [
          { kind: "boolLit", value: true, type: BOOL, loc },
          { kind: "strLit", value: "", type: STRING, loc },
          { kind: "boolLit", value: true, type: BOOL, loc },
          { kind: "boolLit", value: false, type: BOOL, loc },
        ],
        type: VOID,
        loc,
      },
      loc,
    );
  };
  if (argT && isUnitType(argT)) {
    // The unit operand runs once, in argument order, before the passing
    // assertion.
    return passQuietly(lowerer.lowerExpr(argNode));
  }
  const v = lowerer.lowerExpr(argNode);
  const fence = (t: IrType): never =>
    lowerer.noLowering(
      `assert.ifError over '${lowerer.fmt(t)}' values`,
      argNode,
      "numbers, strings, booleans, Errors, null/undefined, and unions of those are the lowered forms",
    );
  const direct = ifErrorLibFn(lowerer, v.type);
  if (direct === "unit") {
    // A unit-typed value that mapped through some other checker spelling:
    // the same passing assertion, after the operand ran (unreachable in
    // practice: the mapTypeOf branch above catches unit checker types).
    return passQuietly(v);
  }
  if (direct !== null) return { kind: "libCall", fn: direct, args: [v], type: VOID, loc };
  // A checked-dynamic argument (test/common's mustSucceed wrapper — the
  // callback's err parameter is untyped): the runtime dispatches over the
  // dyn kind — units pass quietly, %error-marked objects throw with the
  // error's message, everything else with the inspection.
  if (v.type.kind === "dyn") {
    return { kind: "libCall", fn: "assert.ifErrorDyn", args: [v], type: VOID, loc };
  }
  // A composite that can cross into the checked-dynamic tree takes the
  // runtime's dyn arm instead of a fence: Node throws for every non-nullish
  // value, rendering the value's inspection for everything that is not an
  // error (records, arrays, Maps, Sets, functions, symbols). Bytes and class
  // instances keep their fence — the copy would lose the brand or prototype
  // Node renders — and so do cycles, which have no tree.
  if (
    v.type.kind !== "union" &&
    v.type.kind !== "bytes" &&
    v.type.kind !== "object" &&
    v.type.kind !== "moduleNs" &&
    lowerer.dynConvertible(v.type) &&
    !typeReachesCycle(lowerer, v.type)
  ) {
    const fnName = v.type.kind === "func" ? jsFuncNameOf(argNode, lowerer) : null;
    return {
      kind: "libCall",
      fn: "assert.ifErrorDyn",
      args: [
        {
          kind: "dynFrom",
          value: v,
          ...(fnName !== null ? { fnName } : {}),
          type: DYN,
          loc,
        },
      ],
      type: VOID,
      loc,
    };
  }
  if (v.type.kind !== "union") fence(v.type);
  const unionT = v.type as IrType & { kind: "union" };
  const def = lowerer.unions.get(unionT.unionId);
  if (!def) fence(v.type);
  for (const arm of def!.arms) {
    if (ifErrorLibFn(lowerer, arm) === null) fence(arm);
  }
  const helper = ifErrorHelper(lowerer, unionT, loc);
  return { kind: "call", callee: helper, args: [v], type: VOID, loc };
}

/** The interned per-union ifError helper `%assert.iferr.<n>(v): void` —
 * one tag test per arm: unit arms return quietly, every other arm
 * narrows and throws through its typed runtime entry. */
function ifErrorHelper(lowerer: Lowerer, t: IrType & { kind: "union" }, loc: SrcLoc): string {
  const key = `assert.iferr:${typeKey(t)}`;
  const existing = lowerer.assertHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%assert.iferr", key);
  lowerer.assertHelpers.set(key, name);
  const def = lowerer.unions.get(t.unionId);
  if (!def) throw new InternalCompilerError(`assert.ifError over unknown union ${t.unionId}`);
  const v = (): IrExpr => ({ kind: "varRef", localId: "v.0", type: t, loc });
  const doReturn: IrStmt = { kind: "return", value: null, loc };
  const body: IrStmt[] = [];
  def.arms.forEach((arm, tag) => {
    const fn = ifErrorLibFn(lowerer, arm);
    if (fn === null) throw new InternalCompilerError("assert.ifError helper over an unfenced arm");
    const then: IrStmt[] =
      fn === "unit"
        ? [doReturn]
        : [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn,
                args: [
                  { kind: "unionNarrow", unionId: t.unionId, tag, value: v(), type: arm, loc },
                ],
                type: VOID,
                loc,
              },
              loc,
            },
            doReturn,
          ];
    body.push({
      kind: "if",
      cond: {
        kind: "unionIsTag",
        unionId: t.unionId,
        tag,
        negated: false,
        value: v(),
        type: BOOL,
        loc,
      },
      then,
      else_: null,
      loc,
    });
  });
  body.push(doReturn); // unreachable: some arm always matches
  lowerer.liftedFns.push({
    name,
    params: [{ localId: "v.0", name: "v", type: t }],
    returnType: VOID,
    locals: [{ id: "v.0", name: "v", type: t, mutable: false }],
    body,
    loc,
  });
  return name;
}

/** The TOP-LEVEL checker brand of a bytes-typed argument: the constructor
 * name Node's deep equality compares as the prototype. The runtime
 * representation is one ScrBytes for Buffer AND the typed arrays, so the
 * argument's own checker type is the only carrier (the lower-inspect
 * precedent). Null when the spelling is not a recognized constructor —
 * the caller fences. */
const BYTES_BRANDS: ReadonlySet<string> = new Set([
  "Uint8Array",
  "Uint8ClampedArray",
  "Uint16Array",
  "Uint32Array",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "DataView",
]);

function bytesBrandOf(lowerer: Lowerer, node: ts.Expression): string | null {
  const tname = lowerer.checker.typeToString(
    lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(node)),
  );
  const head = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(tname)?.[0] ?? "";
  if (head === "Buffer" || head === "NonSharedBuffer") return "Buffer";
  return BYTES_BRANDS.has(head) ? head : null;
}

/* ── deep equality (deepStrictEqual / notDeepStrictEqual) ──────────────── */

/** Why `t` has no honest deep comparison, or null when it lowers. The
 * fence names the FIRST unsupported constituent instead of emitting a
 * wrong comparison. Recursive record shapes terminate through `visiting`
 * (a shape being checked is assumed fine; its own walk decides). */
function deepUnsupportedReason(lowerer: Lowerer, t: IrType, visiting: Set<string>): string | null {
  switch (t.kind) {
    case "f64":
    case "bigint":
    case "string":
    case "bool":
    case "undefinedT":
    case "nullT":
      return null;
    case "array":
      return deepUnsupportedReason(lowerer, t.elem, visiting);
    case "record": {
      if (visiting.has(t.shapeId)) return null;
      visiting.add(t.shapeId);
      const shape = lowerer.shapes.get(t.shapeId);
      if (!shape) return "this record shape has no deep comparison";
      if (shape.indexValue !== undefined) {
        return "index-signature records have no deep comparison (their key sets are dynamic)";
      }
      for (const f of shape.fields) {
        const why = deepUnsupportedReason(lowerer, f.type, visiting);
        if (why !== null) return why;
      }
      return null;
    }
    case "map": {
      const keyWhy = deepUnsupportedReason(lowerer, t.key, visiting);
      if (keyWhy !== null) return keyWhy;
      return deepUnsupportedReason(lowerer, t.value, visiting);
    }
    case "set":
      return t.elem.kind === "f64" || t.elem.kind === "string" || t.elem.kind === "bool"
        ? null
        : "Sets of non-scalar elements have no deep comparison (Node matches object members structurally)";
    case "union": {
      const def = lowerer.unions.get(t.unionId);
      if (!def) return "this union has no deep comparison";
      for (const arm of def.arms) {
        const why = deepUnsupportedReason(lowerer, arm, visiting);
        if (why !== null) return why;
      }
      return null;
    }
    case "func":
      // Node's deep equality over functions is reference identity (two
      // distinct functions are never deep-equal; the same reference is) —
      // a pointer compare carries it faithfully.
      return null;
    case "symbol":
      // Symbols deep-compare by identity (SameValue primitives) — the
      // pointer IS the identity.
      return null;
    case "bytes":
      // NESTED bytes (an array element, a record field): the Buffer-vs-
      // Uint8Array brand Node compares lives in the checker type of a
      // TOP-LEVEL argument only — no brand survives into shapes.
      return "typed arrays inside composites have no deep comparison (Node compares constructors, which the static element/field type does not carry)";
    case "object":
      return "class instances have no deep comparison (Node compares prototypes and own properties)";
    default:
      return `'${lowerer.fmt(t)}' values have no deep comparison`;
  }
}

/** The interned per-type deep-equality helper `%assert.deq.<n>(a, b):
 * boolean` — Node's strict deep rules over the static type: Object.is
 * numbers, byte-equal strings, per-element arrays, per-field records,
 * tag+payload unions, SameValueZero-keyed Maps with deep values, scalar
 * Sets by membership. Registered in the cache BEFORE the body builds, so
 * recursive record shapes call themselves by name. */
function deepEqHelper(lowerer: Lowerer, t: IrType, loc: SrcLoc, loose = false): string {
  // The loose mode (deepEqual over one union-free type) differs only in
  // numbers: == with NaN equal to NaN.
  const prefix = loose ? "ldeq" : "deq";
  const key = `assert.${prefix}:${typeKey(t)}`;
  const existing = lowerer.assertHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, `%assert.${prefix}`, key);
  lowerer.assertHelpers.set(key, name);

  const a = (): IrExpr => varRef("a.0", t, loc);
  const b = (): IrExpr => varRef("b.0", t, loc);
  const ret = (value: IrExpr): IrStmt => ({ kind: "return", value, loc });
  const retFalse: IrStmt = ret(boolLit(false, loc));
  const not = (operand: IrExpr): IrExpr => ({ kind: "unary", op: "!", operand, type: BOOL, loc });
  const neq = (left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op: "!==",
    left,
    right,
    type: BOOL,
    loc,
  });
  /** if (cond) return false; */
  const bailIf = (cond: IrExpr): IrStmt => ({
    kind: "if",
    cond,
    then: [retFalse],
    else_: null,
    loc,
  });
  /** Deep-compare two same-typed exprs through the per-type helper. */
  const deq = (elemT: IrType, x: IrExpr, y: IrExpr): IrExpr =>
    isUnitType(elemT)
      ? boolLit(true, loc)
      : {
          kind: "call",
          callee: deepEqHelper(lowerer, elemT, loc, loose),
          args: [x, y],
          type: BOOL,
          loc,
        };

  let locals: { id: string; name: string; type: IrType; mutable: boolean }[] = [
    { id: "a.0", name: "a", type: t, mutable: false },
    { id: "b.0", name: "b", type: t, mutable: false },
  ];
  let body: IrStmt[];

  switch (t.kind) {
    case "f64":
      body = [
        ret({
          kind: "libCall",
          fn: loose ? "assert.looseF64Eq" : "assert.sameValue",
          args: [a(), b()],
          type: BOOL,
          loc,
        }),
      ];
      break;
    case "bigint":
      body = [ret({ kind: "libCall", fn: "bigint.eq", args: [a(), b()], type: BOOL, loc })];
      break;
    case "string":
      body = [ret({ kind: "strEq", negated: false, left: a(), right: b(), type: BOOL, loc })];
      break;
    case "bool":
      body = [ret({ kind: "bin", op: "===", left: a(), right: b(), type: BOOL, loc })];
      break;
    case "func":
    case "symbol":
      // Reference identity — Node's deep equality over functions; a
      // symbol IS its pointer identity.
      body = [ret({ kind: "bin", op: "===", left: a(), right: b(), type: BOOL, loc })];
      break;
    case "array": {
      const len = (arr: IrExpr): IrExpr => ({
        kind: "arrIntrinsic",
        method: "length",
        receiver: arr,
        args: [],
        type: F64,
        loc,
      });
      const at = (arr: IrExpr, i: IrExpr): IrExpr => ({
        kind: "arrayGet",
        arr,
        index: i,
        type: t.elem,
        loc,
      });
      locals.push({ id: "i.0", name: "i", type: F64, mutable: true });
      body = [
        bailIf(neq(len(a()), len(b()))),
        countedFor(loc, len(a()), (i) => [bailIf(not(deq(t.elem, at(a(), i), at(b(), i))))]),
        ret(boolLit(true, loc)),
      ];
      break;
    }
    case "record": {
      const shape = lowerer.shapes.get(t.shapeId);
      if (!shape)
        throw new InternalCompilerError(`assert deep-equal of unknown shape ${t.shapeId}`);
      const get = (obj: IrExpr, field: string, type: IrType): IrExpr => ({
        kind: "recordGet",
        obj,
        shapeId: t.shapeId,
        field,
        type,
        loc,
      });
      body = [];
      for (const f of shape.fields) {
        // Own keys must agree: an absent optional field never equals a
        // present one, even one holding undefined.
        const hasA = lowerer.recordFieldPresent(a(), t.shapeId, f.name, loc);
        if (hasA.kind === "recordHas") {
          const hasB = lowerer.recordFieldPresent(b(), t.shapeId, f.name, loc);
          body.push(
            bailIf({ kind: "ternary", cond: hasA, then: not(hasB), else_: hasB, type: BOOL, loc }),
          );
        }
        if (isUnitType(f.type)) continue; // a unit field is equal by type
        body.push(bailIf(not(deq(f.type, get(a(), f.name, f.type), get(b(), f.name, f.type)))));
      }
      body.push(ret(boolLit(true, loc)));
      break;
    }
    case "union": {
      const def = lowerer.unions.get(t.unionId);
      if (!def) throw new InternalCompilerError(`assert deep-equal of unknown union ${t.unionId}`);
      const isTag = (v: IrExpr, tag: number, negated: boolean): IrExpr => ({
        kind: "unionIsTag",
        unionId: t.unionId,
        tag,
        negated,
        value: v,
        type: BOOL,
        loc,
      });
      const narrow = (v: IrExpr, tag: number, armT: IrType): IrExpr => ({
        kind: "unionNarrow",
        unionId: t.unionId,
        tag,
        value: v,
        type: armT,
        loc,
      });
      body = [];
      def.arms.forEach((arm, tag) => {
        body.push({
          kind: "if",
          cond: isTag(a(), tag, false),
          then: [
            bailIf(isTag(b(), tag, true)),
            ret(deq(arm, narrow(a(), tag, arm), narrow(b(), tag, arm))),
          ],
          else_: null,
          loc,
        });
      });
      body.push(retFalse); // unreachable: some arm always matches
      break;
    }
    case "map": {
      const mi = (
        method: "size" | "iterCount" | "iterLive" | "iterKey" | "iterValue" | "has" | "get",
        receiver: IrExpr,
        args: IrExpr[],
        type: IrType,
      ): IrExpr => ({ kind: "mapIntrinsic", method, receiver, args, type, loc });
      const valueT = t.value;
      const hasUndefArm =
        valueT.kind === "union" &&
        (lowerer.unions.get(valueT.unionId)?.arms.some((arm) => arm.kind === "undefinedT") ??
          false);
      const getT = hasUndefArm ? valueT : lowerer.withUndefinedArm(valueT);
      locals.push(
        { id: "i.0", name: "i", type: F64, mutable: true },
        { id: "k.0", name: "k", type: t.key, mutable: false },
        { id: "av.0", name: "av", type: valueT, mutable: false },
        { id: "bv.0", name: "bv", type: getT, mutable: false },
      );
      const i = (): IrExpr => varRef("i.0", F64, loc);
      const k = (): IrExpr => varRef("k.0", t.key, loc);
      // The b-side value: get() answers `V | undefined`; has() already
      // proved presence, so a plain V narrows through the value arm.
      const bValue: IrExpr =
        getT === valueT
          ? varRef("bv.0", getT, loc)
          : {
              kind: "unionNarrow",
              unionId: (getT as IrType & { kind: "union" }).unionId,
              tag: lowerer.armTag((getT as IrType & { kind: "union" }).unionId, valueT),
              value: varRef("bv.0", getT, loc),
              type: valueT,
              loc,
            };
      body = [
        bailIf(neq(mi("size", a(), [], F64), mi("size", b(), [], F64))),
        countedFor(loc, mi("iterCount", a(), [], F64), () => [
          {
            kind: "if",
            cond: not(mi("iterLive", a(), [i()], BOOL)),
            then: [{ kind: "continue", loc }],
            else_: null,
            loc,
          },
          { kind: "varDecl", localId: "k.0", init: mi("iterKey", a(), [i()], t.key), loc },
          bailIf(not(mi("has", b(), [k()], BOOL))),
          { kind: "varDecl", localId: "av.0", init: mi("iterValue", a(), [i()], valueT), loc },
          { kind: "varDecl", localId: "bv.0", init: mi("get", b(), [k()], getT), loc },
          bailIf(not(deq(valueT, varRef("av.0", valueT, loc), bValue))),
        ]),
        ret(boolLit(true, loc)),
      ];
      break;
    }
    case "set": {
      const si = (
        method: "size" | "iterCount" | "iterLive" | "iterKey" | "has",
        receiver: IrExpr,
        args: IrExpr[],
        type: IrType,
      ): IrExpr => ({ kind: "setIntrinsic", method, receiver, args, type, loc });
      locals.push({ id: "i.0", name: "i", type: F64, mutable: true });
      const i = (): IrExpr => varRef("i.0", F64, loc);
      body = [
        bailIf(neq(si("size", a(), [], F64), si("size", b(), [], F64))),
        countedFor(loc, si("iterCount", a(), [], F64), () => [
          {
            kind: "if",
            cond: not(si("iterLive", a(), [i()], BOOL)),
            then: [{ kind: "continue", loc }],
            else_: null,
            loc,
          },
          bailIf(not(si("has", b(), [si("iterKey", a(), [i()], t.elem)], BOOL))),
        ]),
        ret(boolLit(true, loc)),
      ];
      break;
    }
    default:
      throw new InternalCompilerError(
        `assert deep-equal helper over unexpected type ${typeKey(t)}`,
      );
  }

  // CYCLE-CAPABLE containers (recursive record types and their arrays/
  // maps) wrap the structural walk in the runtime PAIR MEMO: identical
  // references are deep-equal without walking, and a (a, b) pair already
  // being compared answers equal — Node's memoization, so equal cyclic
  // structures compare true instead of recursing forever. The walk moves
  // into a sibling function; `name` becomes the memo wrapper every caller
  // (recursion included) enters through.
  if (
    (t.kind === "record" || t.kind === "array" || t.kind === "map") &&
    typeReachesItself(lowerer, t)
  ) {
    const walkName = `${name}.walk`;
    lowerer.liftedFns.push({
      name: walkName,
      params: [
        { localId: "a.0", name: "a", type: t },
        { localId: "b.0", name: "b", type: t },
      ],
      returnType: BOOL,
      locals,
      body,
      loc,
    });
    locals = [
      { id: "a.0", name: "a", type: t, mutable: false },
      { id: "b.0", name: "b", type: t, mutable: false },
      { id: "eq.0", name: "eq", type: BOOL, mutable: false },
    ];
    body = [
      {
        kind: "if",
        cond: { kind: "bin", op: "===", left: a(), right: b(), type: BOOL, loc },
        then: [ret(boolLit(true, loc))],
        else_: null,
        loc,
      },
      {
        kind: "if",
        cond: { kind: "libCall", fn: "assert.deqEnter", args: [a(), b()], type: BOOL, loc },
        then: [ret(boolLit(true, loc))],
        else_: null,
        loc,
      },
      {
        kind: "varDecl",
        localId: "eq.0",
        init: { kind: "call", callee: walkName, args: [a(), b()], type: BOOL, loc },
        loc,
      },
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "assert.deqLeave", args: [], type: VOID, loc },
        loc,
      },
      ret(varRef("eq.0", BOOL, loc)),
    ];
  }

  lowerer.liftedFns.push({
    name,
    params: [
      { localId: "a.0", name: "a", type: t },
      { localId: "b.0", name: "b", type: t },
    ],
    returnType: BOOL,
    locals,
    body,
    loc,
  });
  return name;
}
