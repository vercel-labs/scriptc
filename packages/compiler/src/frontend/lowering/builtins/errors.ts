import * as ts from "../../ts7/adapter.js";
import { withUnitArm } from "../../type-mapper.js";
import { type Lowerer } from "../lowerer.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { dynUndefinedExpr } from "../../../ir/build.js";
import { isSafeToDiscard } from "../expressions/evaluation-safety.js";
import { builtinErrorNew, classHasIndexSignature, type ClassInfo } from "../lower-classes.js";
import {
  BOOL,
  CAUGHT,
  DYN,
  DYN_CLASS_PROPERTIES,
  F64,
  type IrExpr,
  type IrStmt,
  type IrType,
  NULL_T,
  STRING,
  typeKey,
  UNDEFINED_T,
  VOID,
} from "../../../ir/ir.js";

const ASSERTION_ERROR_PROPERTIES: ReadonlySet<string> = new Set([
  "actual",
  "expected",
  "operator",
  "generatedMessage",
  "diff",
]);

/** True for child_process.ExecException and ExecFileException, the
 * callback errors of exec and execFile. Their `code` is the
 * child's numeric exit status (null after a signal), which the runtime
 * error's string code slot does not hold: a direct read answers from the
 * error's checked-dynamic node, while `in` tests and typeof tests of `code`
 * still refuse rather than answer from the slot. */
export function isExecExceptionType(lowerer: Lowerer, t: ts.Type): boolean {
  const sym = t.getSymbol();
  if (sym === undefined) return false;
  // `exec`'s callback error is ExecException; `execFile`'s is the
  // ExecFileException alias over it.
  const name = ts.symbolName(sym);
  return (
    (name === "ExecException" || name === "ExecFileException") &&
    sym.declarations.some(
      (d) => ts.isInterfaceDeclaration(d) && lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
    )
  );
}

export function refuseExecExceptionCode(lowerer: Lowerer, node: ts.Node): never {
  return lowerer.noLowering(
    "ExecException.code",
    node,
    "spawn reports the exit status through its 'close' event",
  );
}

/** `.code` and `.cause` on an error-hierarchy receiver. The latter reads
 * the hidden dyn slot installed by constructor options. The former is NodeJS.ErrnoException's
 * member (the fallback declares the same shape): the runtime Error's
 * code slot as `string | undefined` — the errno name where a throw site
 * stamped one (fs, exec spawn/timeout, process.kill, the spawn 'error'
 * event), undefined everywhere else. Stdlib provenance required (a user
 * class's own `code` field takes the ordinary field paths — its
 * declaration is not stdlib). Reads only: writes keep their fence (no
 * compiled program constructs an errno error). Null for non-error
 * receivers and non-stdlib members, so the chain keeps trying. */
/** Error members with slots of their own: never read through the dynamic
 * node, even when an intersection restates them. */
/** The Error subclasses of the language whose instances are the Error
 * root's layout and nothing more (DOMException and AggregateError keep
 * state of their own beyond it). */
const STANDARD_ERROR_SUBCLASSES: ReadonlySet<string> = new Set([
  "%TypeError",
  "%RangeError",
  "%SyntaxError",
  "%ReferenceError",
  "%EvalError",
  "%URIError",
]);

const ERROR_SLOT_MEMBERS = new Set([
  "code",
  "cause",
  "stack",
  "message",
  "name",
  "errno",
  "syscall",
  "path",
  "dest",
]);

/** True when the property is declared on child_process's ExecException or
 * its ExecFileException. The lowered receiver type is the mapped %Error, so
 * the expression's type no longer names the interface; the member's own
 * declaration does. ExecFileException is a type alias whose `code` sits in
 * an intersection member's literal, so the ancestor walk accepts a type
 * alias as well as an interface. */
function execExceptionMember(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  const sym = lowerer.checker.getSymbolAtLocation(expr.name);
  for (const decl of sym?.declarations ?? []) {
    if (!ts.isPropertySignature(decl)) continue;
    for (let node: ts.Node | undefined = decl.parent; node; node = node.parent) {
      const named =
        ts.isInterfaceDeclaration(node) &&
        (node.name.text === "ExecException" || node.name.text === "ExecFileException");
      const alias = ts.isTypeAliasDeclaration(node) && node.name.text === "ExecFileException";
      if (!named && !alias) continue;
      if (lowerer.isStdlibFile(ts.getSourceFileOfNode(node))) return true;
    }
  }
  return false;
}

export function lowerErrorCodeProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  // `?.code` re-dispatches through the optional-chain machinery (the
  // mdns `(r.error as ErrnoException | undefined)?.code` idiom): the
  // chain-handled marker means the receiver already narrowed to the
  // non-unit arm and reads as chainRecv below.
  if (expr.questionDotToken && !lowerer.chainHandled.has(expr)) return null;
  const recvT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (recvT?.kind !== "object") return null;
  // %DOMException's OWN read surface first: `code` is the WebIDL legacy
  // NUMBER (never the errno string slot), and `cause` reads the options
  // form's stored value (Node's undefined when absent). Both live in
  // runtime slots beyond the ScrError prefix, reached by dedicated
  // libCalls.
  if (recvT.className === "%DOMException" && lowerer.isStdlibMember(expr)) {
    if (expr.name.text === "code") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return {
        kind: "libCall",
        fn: "error.domCode",
        args: [receiver],
        type: F64,
        loc: locOf(expr),
      };
    }
    if (expr.name.text === "cause") {
      const receiver = lowerer.lowerExpr(expr.expression);
      return {
        kind: "libCall",
        fn: "error.domCause",
        args: [receiver],
        type: DYN,
        loc: locOf(expr),
      };
    }
  }
  // child_process.ExecException's metadata is Node's shape, not Error's
  // errno slot. The runtime sets `code`, `killed` and `signal` as own
  // properties of the callback error: a numeric exit status (null after a
  // signal), the errno string when the spawn itself failed, and killed and
  // signal only once the child started. Read them from the error's
  // checked-dynamic node at the shapes Node answers. `code` and `signal`
  // can be null after a kill even though @types/node declares no null arm,
  // so the lowered type names the values Node actually answers.
  if (
    (expr.name.text === "code" || expr.name.text === "killed" || expr.name.text === "signal") &&
    execExceptionMember(lowerer, expr)
  ) {
    const receiver = lowerer.lowerExpr(expr.expression);
    const loc = locOf(expr);
    const value: IrExpr = {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(receiver, DYN),
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      type: DYN,
      loc,
    };
    // The declared property type (bool | undefined, Signals | undefined,
    // number | string | undefined), plus the null arm Node answers after a
    // signal. withUnitArm sorts the arms, which the union's tag mapping
    // and the checked conversion depend on.
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? DYN;
    // `code` is the exit status (a number, null after a signal) or the
    // errno name of a spawn failure (a string, e.g. ENOENT), whichever
    // @types/node declares: the lowered type names every value Node
    // answers, sorted the way the union's tag mapping requires.
    const codeArms = [F64, STRING, NULL_T, UNDEFINED_T].sort((a, b) =>
      typeKey(a) < typeKey(b) ? -1 : typeKey(a) > typeKey(b) ? 1 : 0,
    );
    const type: IrType =
      expr.name.text === "killed"
        ? declared
        : expr.name.text === "signal"
          ? (withUnitArm(declared, "nullT", lowerer.unions) ?? declared)
          : { kind: "union", unionId: lowerer.unions.intern(codeArms) };
    return lowerer.coerceToExpected(value, type);
  }
  // %AggregateError's `errors` list lives in the runtime slot beyond the
  // ScrError prefix; the read answers the same dyn array every time.
  if (
    recvT.className === "%AggregateError" &&
    expr.name.text === "errors" &&
    lowerer.isStdlibMember(expr)
  ) {
    const receiver = lowerer.lowerExpr(expr.expression);
    const loc = locOf(expr);
    // A narrowed checked-dynamic receiver reads its error view's property.
    if (receiver.type.kind === "dyn") {
      const key: IrExpr = { kind: "strLit", value: "errors", type: STRING, loc };
      return { kind: "dynKeyGet", value: receiver, key, type: DYN, loc };
    }
    return {
      kind: "libCall",
      fn: "error.aggregateErrors",
      args: [receiver],
      type: DYN,
      loc: locOf(expr),
    };
  }
  // %AssertionError's actual, expected, operator, generatedMessage and
  // diff, and %SuppressedError's error and suppressed, are properties of
  // the error's dyn view, read at the declared type.
  if (
    ((recvT.className === "%AssertionError" && ASSERTION_ERROR_PROPERTIES.has(expr.name.text)) ||
      (recvT.className === "%SuppressedError" &&
        (expr.name.text === "error" || expr.name.text === "suppressed"))) &&
    lowerer.isStdlibMember(expr)
  ) {
    const receiver = lowerer.lowerExpr(expr.expression);
    const loc = locOf(expr);
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? DYN;
    return lowerer.coerceToExpected(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(receiver, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      declared,
    );
  }
  // A member an `Error & { ... }` intersection adds beyond Error's own and
  // the system-error metadata (`Object.assign(new Error(m), { status })`):
  // an own property of the error's checked-dynamic node, read at the
  // declared type (the intersection mapping admits only checkable types).
  if (
    recvT.className === "%Error" &&
    !ERROR_SLOT_MEMBERS.has(expr.name.text) &&
    !expr.questionDotToken &&
    !lowerer.isStdlibMember(expr) &&
    lowerer.typeOf(expr.expression).isIntersectionType()
  ) {
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
    if (declared && declared.kind !== "void") {
      const receiver = lowerer.lowerExpr(expr.expression);
      const loc = locOf(expr);
      return lowerer.coerceToExpected(
        {
          kind: "dynKeyGet",
          value: lowerer.coerceToExpected(receiver, DYN),
          key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
          type: DYN,
          loc,
        },
        declared,
      );
    }
  }
  // A program class under the receiver's class can carry its own `code`
  // (a declared field or a property added through an untyped reference),
  // which Node reads instead of the errno code: read through the error's
  // dynamic view, which answers both.
  const systemField =
    ["errno", "syscall", "path", "dest"].includes(expr.name.text) ||
    (expr.name.text === "code" && programClassMayOwnCode(lowerer, recvT.className));

  if (
    !systemField &&
    expr.name.text !== "code" &&
    expr.name.text !== "cause" &&
    expr.name.text !== "stack"
  )
    return null;
  // Error-rooted classes only — builtin or user subclass (both embed the
  // code and cause slots in their layout prefix).
  let info = lowerer.classes.get(recvT.className) ?? null;
  while (info && info.base) info = info.base;
  if (!info || info.def.name !== "%Error") return null;
  if (
    !lowerer.isStdlibMember(expr) &&
    !(recvT.className === "%Error" && lowerer.typeOf(expr.expression).isIntersectionType())
  )
    return null;
  if (expr.name.text === "code" && isExecExceptionType(lowerer, lowerer.typeOf(expr.expression))) {
    refuseExecExceptionCode(lowerer, expr);
  }
  // A read through an `Error & { … }` assertion keeps the value's own class
  // fields: lowering the asserted type would answer the shared Error view and
  // lose a program subclass's field (Node reads the field).
  const receiverNode = systemField
    ? withoutParenthesesTypeWrappers(expr.expression)
    : expr.expression;
  const rawReceiver = lowerer.lowerExpr(receiverNode);
  // A checked-dynamic value narrowed to a standard Error subclass (`err
  // instanceof TypeError` on an unknown): these members are slots of the
  // Error root every error class shares, so the value enters through the
  // root's checked conversion. Any error answers as in Node; a value that
  // is no error throws.
  const receiver =
    rawReceiver.type.kind === "dyn"
      ? lowerer.coerceInto(
          receiverNode,
          rawReceiver,
          STANDARD_ERROR_SUBCLASSES.has(recvT.className)
            ? { kind: "object", className: "%Error" }
            : recvT,
        )
      : rawReceiver;
  if (systemField) {
    const loc = locOf(expr);
    return lowerer.coerceToExpected(
      {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(receiver, DYN),
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        type: DYN,
        loc,
      },
      expr.name.text === "code"
        ? lowerer.envValueType()
        : lowerer.withUndefinedArm(expr.name.text === "errno" ? F64 : STRING),
    );
  }
  return {
    kind: "libCall",
    fn:
      expr.name.text === "stack"
        ? "error.stack"
        : expr.name.text === "cause"
          ? "error.cause"
          : "error.code",
    args: [receiver],
    type:
      expr.name.text === "stack"
        ? STRING
        : expr.name.text === "cause"
          ? DYN
          : lowerer.envValueType(),
    loc: locOf(expr),
  };
}

/** Whether a class declared in the program, `className` or one of its
 * subclasses, has its own `code` field or a dynamic property bag, or
 * declares `code` without storage: an index signature or a `declare` field
 * (its `code` is a property of the instance, written before any bag
 * exists). The runtime error classes keep `code` in the errno slot. */
function programClassMayOwnCode(lowerer: Lowerer, className: string): boolean {
  for (const [name, info] of lowerer.classes) {
    if (info.def.runtime) continue;
    if (name !== className && !lowerer.isSubclassOf(name, className)) continue;
    if (info.def.fields.some((f) => f.name === "code" || f.name === DYN_CLASS_PROPERTIES))
      return true;
    if (classHasIndexSignature(info) || info.erasedFields?.has("code") === true) return true;
    if (classChainHasCodeAccessor(info)) return true;
  }
  return false;
}

/** Whether the class or an ancestor declares a `code` accessor: its getter
 * or setter is an own property of the instance in Node, so the read must go
 * through the value's dynamic view rather than the runtime errno slot. */
function classChainHasCodeAccessor(info: ClassInfo): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base)
    if (c.methods.has("get:code") || c.methods.has("set:code")) return true;
  return false;
}

/** Whether instances of the program class `className` keep `code`
 * themselves, not in the runtime error's code slot: a `code` field, or a
 * `code` declared without storage (an index signature, a `declare` field),
 * which is an own property of the instance. */
export function classHoldsOwnCode(lowerer: Lowerer, className: string): boolean {
  const info = lowerer.classes.get(className);
  if (!info || info.def.runtime) return false;
  if (info.def.fields.some((f) => f.name === "code") || classHasIndexSignature(info)) return true;
  if (classChainHasCodeAccessor(info)) return true;
  for (let c: typeof info | null = info; c; c = c.base)
    if (c.erasedFields?.has("code") === true) return true;
  return false;
}

/** The program classes below `className` whose instances keep `code`
 * themselves (classHoldsOwnCode). Outermost classes only: an instance of a
 * subclass is an instance of the class listed. */
export function classesHoldingOwnCode(lowerer: Lowerer, className: string): string[] {
  const holders: string[] = [];
  for (const name of lowerer.classes.keys()) {
    if (name === className || !lowerer.isSubclassOf(name, className)) continue;
    if (classHoldsOwnCode(lowerer, name)) holders.push(name);
  }
  return holders.filter(
    (name) => !holders.some((other) => other !== name && lowerer.isSubclassOf(name, other)),
  );
}

/** Whether values of `type` are errors: class instances whose class is
 * %Error or extends it. A subclass of a class that does not extend Error
 * cannot be an error either, so the answer depends on the static class
 * alone. */
function isErrorClassType(lowerer: Lowerer, type: IrType): boolean {
  return (
    type.kind === "object" &&
    (type.className === "%Error" || lowerer.isSubclassOf(type.className, "%Error"))
  );
}

/** Error classes that construct when called without `new`. */
const CALLABLE_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "%Error",
  "%TypeError",
  "%RangeError",
  "%SyntaxError",
  "%ReferenceError",
  "%EvalError",
  "%URIError",
]);

/** `Error(message?, options?)` and `Error.call(thisArg, message?, options?)`
 * (an ES5 constructor function's `Error.call(this)`), and the same for the
 * other standard error classes: called as a function, the constructor
 * returns a new error and ignores the receiver. `thisArg` is evaluated
 * first. Null for other callees. */
export function lowerErrorFunctionCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  if (call.questionDotToken) return null;
  let callee = call.expression;
  let args = call.arguments.nodes;
  let thisArg: ts.Expression | undefined;
  const viaCall =
    ts.isPropertyAccessExpression(callee) &&
    !callee.questionDotToken &&
    callee.name.text === "call" &&
    ts.isIdentifier(callee.expression);
  if (viaCall) {
    callee = (callee as ts.PropertyAccessExpression).expression;
    thisArg = args[0];
    args = args.slice(1);
  }
  if (!ts.isIdentifier(callee) || args.some(ts.isSpreadElement)) return null;
  if (thisArg && ts.isSpreadElement(thisArg)) return null;
  const info = lowerer.builtinErrorInfoOf(lowerer.checker.getSymbolAtLocation(callee));
  if (!info || !CALLABLE_ERROR_CLASSES.has(info.def.name)) return null;
  const loc = locOf(call);
  const stmts: IrStmt[] = [];
  if (thisArg) {
    const receiver = lowerer.lowerExpr(thisArg);
    if (receiver.kind !== "varRef" && receiver.kind !== "unitLit")
      stmts.push({ kind: "exprStmt", expr: receiver, loc: receiver.loc });
  }
  const error = builtinErrorNew(info.def.name, lowerer.errorConstructorArgs(args, loc, call), loc);
  return stmts.length > 0
    ? { kind: "seqExpr", stmts, result: error, type: error.type, loc }
    : error;
}

/** `Error.isError(value)`. A catch binding tests its payload against the
 * Error class, an `unknown` value tests the checked-dynamic tree's error
 * encoding, and a union tests its runtime tag against the arms whose class
 * extends Error. Every other type answers statically: true for class
 * instances whose class extends Error, false otherwise. The argument is
 * evaluated in every case. Null when the callee is not the standard
 * library's Error.isError. */
export function lowerErrorIsErrorCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (lowerer.stdlibGlobalMember(access, "Error") !== "isError") return null;
  if (call.arguments.nodes.length !== 1) return null;
  const argNode = call.arguments.nodes[0]!;
  const loc = locOf(call);
  const caughtLocal = lowerer.caughtLocalOf(argNode);
  if (caughtLocal) {
    return {
      kind: "caughtTest",
      value: { kind: "varRef", localId: caughtLocal.id, type: CAUGHT, loc },
      test: "instanceof",
      className: "%Error",
      type: BOOL,
      loc,
    };
  }
  const arg = lowerer.lowerExpr(argNode);
  if (arg.type.kind === "dyn") {
    return { kind: "dynTest", test: "error", value: arg, type: BOOL, loc };
  }
  if (arg.type.kind === "union") {
    const union = lowerer.unions.get(arg.type.unionId);
    if (!union || union.arms.some((a) => a.kind === "dyn" || a.kind === "caught")) {
      lowerer.unsupported(
        "SC1090",
        argNode,
        `Error.isError on '${lowerer.fmt(arg.type)}' values (narrow first, or pass the value as 'unknown')`,
      );
    }
    const local = lowerer.declareHiddenLocal("%isErrorValue", arg.type);
    const value: IrExpr = { kind: "varRef", localId: local.id, type: arg.type, loc };
    let result: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
    union.arms.forEach((arm, tag) => {
      if (!isErrorClassType(lowerer, arm)) return;
      const test: IrExpr = {
        kind: "unionIsTag",
        unionId: union.id,
        tag,
        negated: false,
        value,
        type: BOOL,
        loc,
      };
      result =
        result.kind === "boolLit"
          ? test
          : { kind: "logical", op: "||", left: result, right: test, type: BOOL, loc };
    });
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: arg, loc }],
      result,
      type: BOOL,
      loc,
    };
  }
  const result: IrExpr = {
    kind: "boolLit",
    value: isErrorClassType(lowerer, arg.type),
    type: BOOL,
    loc,
  };
  // Literals and local reads have no effects to keep, and a bare unit
  // literal is not a statement.
  if (
    arg.kind === "varRef" ||
    arg.kind === "unitLit" ||
    arg.kind === "numLit" ||
    arg.kind === "strLit" ||
    arg.kind === "boolLit"
  )
    return result;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: arg, loc }],
    result,
    type: BOOL,
    loc,
  };
}

/** The class whose constructor body `node` is directly in (not inside a
 * nested function): while it runs, `new` of that class is on the stack. */
function enclosingConstructorClass(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  for (let n = node.parent; n !== undefined; n = n.parent) {
    if (ts.isConstructorDeclaration(n))
      return ts.isClassDeclaration(n.parent) || ts.isClassExpression(n.parent)
        ? n.parent
        : undefined;
    if (ts.isFunctionLike(n) && !ts.isArrowFunction(n)) return undefined;
  }
  return undefined;
}

/** Whether `access` (`this.constructor`) reads a `constructor` accessor
 * declared on the class or a base class. */
function readsConstructorAccessor(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  const property = lowerer.checker.getPropertyOfType(
    lowerer.typeOf(access.expression),
    "constructor",
  );
  return property !== undefined && (property.flags & ts.SymbolFlags.GetAccessor) !== 0;
}

/** `Error.captureStackTrace(target, constructorOpt?)`, also through `?.`:
 * target.stack becomes the target's heading and the current stack frames,
 * as V8 does it (scr_error_capture_stack_trace). The target is an error, a
 * checked-dynamic object, or a primitive (a TypeError at run time).
 * constructorOpt leaves out the frames up to and including its topmost call:
 * a function declaration skips through its own frame; `this.constructor`,
 * `new.target` or the class's own name inside a class constructor leave the
 * frames from the code that ran `new`, which are the current frames
 * (constructors have no frames of their own). Other targets are refused,
 * and so are other constructorOpt values in TypeScript; JavaScript evaluates
 * them and keeps all frames. Null when the callee is not the standard
 * library's Error.captureStackTrace. */
export function lowerErrorCaptureStackTraceCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.stdlibGlobalMember(access, "Error") !== "captureStackTrace") return null;
  const args = call.arguments.nodes;
  const loc = locOf(call);
  if (args.length < 1 || args.length > 2 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "Error.captureStackTrace arguments",
      call,
      "pass a target and an optional constructor",
    );
  }
  const target = lowerer.lowerExpr(args[0]!);
  // Primitives (and unions of them) reach the runtime, which throws V8's
  // TypeError for them; a function value is one object the boxed target
  // really is (its own property table), so the stack a program reads back
  // through the function is the one captured. Other typed objects without a
  // checked-dynamic view are refused, since a boxed copy would not show the
  // stack.
  const primitive =
    ["f64", "string", "bool", "nullT", "undefinedT", "bigint"].includes(target.type.kind) ||
    (target.type.kind === "union" &&
      lowerer.dynConvertible(target.type) &&
      (lowerer.unions.get(target.type.unionId)?.arms ?? []).every((arm) =>
        ["f64", "string", "bool", "nullT", "undefinedT", "bigint"].includes(arm.kind),
      ));
  const functionTarget = target.type.kind === "func" && lowerer.dynConvertible(target.type);
  if (
    target.type.kind !== "dyn" &&
    !primitive &&
    !functionTarget &&
    !isErrorClassType(lowerer, target.type)
  ) {
    lowerer.noLowering(
      `Error.captureStackTrace on '${lowerer.fmt(target.type)}' values`,
      args[0]!,
      "pass an Error instance, a function, or an untyped object in JavaScript",
    );
  }
  let through = "";
  let skip = false;
  // A JavaScript constructorOpt that is not a recognized form still
  // evaluates, after the target and before the capture, as V8 evaluates
  // the call's arguments: its getters and calls run and its exceptions
  // propagate.
  let evaluated: IrExpr | null = null;
  const ctor = args[1];
  if (ctor !== undefined) {
    let node: ts.Expression = ctor;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    const symbol = ts.isIdentifier(node) ? lowerer.checker.getSymbolAtLocation(node) : undefined;
    const resolved =
      symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias
        ? lowerer.checker.getAliasedSymbol(symbol)
        : symbol;
    const cls = enclosingConstructorClass(call);
    const constructing =
      (ts.isPropertyAccessExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ThisKeyword &&
        node.name.text === "constructor") ||
      (ts.isMetaProperty(node) && node.name.text === "target") ||
      (resolved !== undefined &&
        cls?.name !== undefined &&
        lowerer.checker.getSymbolAtLocation(cls.name) === resolved);
    const sig = resolved !== undefined ? lowerer.fnSigsBySymbol.get(resolved) : undefined;
    if (constructing && cls !== undefined) {
      skip = false;
      // `this.constructor` runs a `constructor` getter of the class, whose
      // calls and exceptions are observable.
      if (ts.isPropertyAccessExpression(node) && readsConstructorAccessor(lowerer, node)) {
        const value = lowerer.lowerExpr(ctor);
        if (!isSafeToDiscard(value)) evaluated = value;
      }
    } else if (sig !== undefined) {
      lowerer.noteEdge(sig.name);
      through = sig.name;
      skip = true;
    } else if (isJsSourceFile(ts.getSourceFileOfNode(call))) {
      // JavaScript (undici's `captureStackTrace(err, module.exports.fetch)`)
      // keeps every frame: the same frames V8 keeps, and the ones above them.
      skip = false;
      const value = lowerer.lowerExpr(ctor);
      if (!isSafeToDiscard(value)) evaluated = value;
    } else {
      lowerer.noLowering(
        "Error.captureStackTrace with this constructor argument",
        ctor,
        "pass a function declaration, or this.constructor or the class inside its constructor",
      );
    }
  }
  const stmts: IrStmt[] = [];
  let receiver = lowerer.coerceToExpected(target, DYN);
  if (evaluated !== null) {
    // V8 captures onto the target value it evaluated first. The constructor
    // argument may assign the variable or field the target was read from, so
    // even a plain read is kept in a local before the argument runs.
    const local = lowerer.declareHiddenLocal("%captureTarget", DYN);
    stmts.push({ kind: "varDecl", localId: local.id, init: receiver, loc });
    receiver = { kind: "varRef", localId: local.id, type: DYN, loc };
    stmts.push({ kind: "exprStmt", expr: evaluated, loc });
  }
  const capture: IrExpr = {
    kind: "libCall",
    fn: "error.captureStackTrace",
    args: [
      receiver,
      { kind: "strLit", value: through, type: STRING, loc },
      { kind: "boolLit", value: skip, type: BOOL, loc },
    ],
    type: VOID,
    loc,
  };
  stmts.push({ kind: "exprStmt", expr: capture, loc });
  return {
    kind: "seqExpr",
    stmts,
    result: dynUndefinedExpr(loc),
    type: DYN,
    loc,
  };
}
