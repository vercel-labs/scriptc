/* Code generation from strings: `eval(...)`, `new Function(...)`,
 * `Function(...)`, and `<function>.constructor(...)`. A compiled binary
 * embeds no JavaScript engine, so scriptc answers exactly as
 * `node --disallow-code-generation-from-strings` does:
 * every call throws the catchable EvalError "Code generation from strings
 * disallowed for this context". Packages that probe for code generation
 * (zod 4's `allowsEval`, template engines, CSP-aware JITs) then take their
 * interpreted paths. The arguments still evaluate first, in order, and the
 * Function constructor converts each to a string before it refuses, as
 * V8's CreateDynamicFunction does; eval refuses without converting. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { isJsSourceFile, locOf } from "../program.js";
import {
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  type IrType,
  type SrcLoc,
  STRING,
} from "../../ir/ir.js";
import { dynUndefinedExpr, nodeThrowExpr, strLit, varRef } from "../../ir/build.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import { v8CalleeText } from "./expressions/narrowing.js";
import { lowerGlobalObjectValue } from "./lower-global-value.js";
import { dynArgumentPack, lowerSpreadArgsCall } from "./call-arguments.js";
import { checkedClassConstruction, checkedClassConstructionPacked } from "./class-construction.js";
import { ambientUndefReadType, contextualUndefReadType } from "./lower-namespaces.js";
import { stdlibGlobalNameOf } from "./surfaces.js";

export const CODE_GENERATION_DISALLOWED =
  "Code generation from strings disallowed for this context";

/** The code-generation entry point a callee names: the stdlib `eval` or
 * `Function` global (directly, through `globalThis.`, or through a stable
 * alias), or the indirect-eval spelling `(0, eval)`. Null otherwise. */
export function codeGenerationCalleeOf(
  lowerer: Lowerer,
  callee: ts.Expression,
): "eval" | "Function" | null {
  let e = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken) {
    return codeGenerationCalleeOf(lowerer, e.right) === "eval" ? "eval" : null;
  }
  // `<function>.constructor` is the Function constructor itself (Node's
  // Function.prototype.constructor), so calling or constructing it refuses
  // like the global spelling.
  if (functionConstructorReceiverOf(lowerer, e) !== null) return "Function";
  // Syntactic pre-check first: every call and construction asks, and only
  // these spellings can name the globals (aliases are stdlib-resolved
  // symbols, checked below only when the spelling could match).
  const text = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null;
  if (text === null) return null;
  if (text !== "eval" && text !== "Function" && !hasCodeGenerationAlias(lowerer)) return null;
  const name = stdlibGlobalNameOf(lowerer, e);
  return name === "eval" || name === "Function" ? name : null;
}

/** The receiver of a `constructor` read that answers the Function
 * constructor: `<function>.constructor` and `<function>["constructor"]`,
 * when the receiver is a function value whose type keeps the inherited
 * Function.prototype member. A function the program gives its own
 * `constructor` property keeps its own value, and an optional chain can
 * short-circuit before the read, so neither is code generation. */
export function functionConstructorReceiverOf(
  lowerer: Lowerer,
  callee: ts.Expression,
): ts.Expression | null {
  let e = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const receiver =
    ts.isPropertyAccessExpression(e) &&
    e.questionDotToken === undefined &&
    e.name.text === "constructor"
      ? e.expression
      : ts.isElementAccessExpression(e) &&
          e.questionDotToken === undefined &&
          ts.isStringLiteral(e.argumentExpression) &&
          e.argumentExpression.text === "constructor"
        ? e.expression
        : null;
  if (receiver === null) return null;
  try {
    const type = lowerer.checker.getNonNullableType(lowerer.typeOf(receiver));
    const checker = lowerer.checker;
    if (
      checker.getCallSignatures(type).length === 0 &&
      checker.getConstructSignatures(type).length === 0
    )
      return null;
    const member = checker.getPropertyOfType(type, "constructor");
    if (member !== undefined && !lowerer.isStdlibSymbol(member)) return null;
    return receiver;
  } catch {
    // A checker query about a node that never lowered answers nothing; the
    // read keeps its ordinary lowering.
    return null;
  }
}

/** Some stable binding aliases `eval` or `Function` (`const F = Function`,
 * zod 4's spelling). */
function hasCodeGenerationAlias(lowerer: Lowerer): boolean {
  for (const name of lowerer.stdlibGlobalAliases.values()) {
    if (name === "eval" || name === "Function") return true;
  }
  return false;
}

/** The comma operands an indirect eval evaluates before the call: `a` in
 * `(a, eval)(...)`, outermost first. */
function indirectEvalPrefix(callee: ts.Expression): ts.Expression[] {
  let e = callee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.CommaToken) return [];
  return [...indirectEvalPrefix(e.left), e.left, ...indirectEvalPrefix(e.right)].filter(
    (operand) => {
      let o = operand;
      while (ts.isParenthesizedExpression(o)) o = o.expression;
      return !(ts.isBinaryExpression(o) && o.operatorToken.kind === ts.SyntaxKind.CommaToken);
    },
  );
}

/** Lowers a code-generation call or construction to Node's refusal under
 * --disallow-code-generation-from-strings: the callee's own operands, then
 * the arguments in order (converted to strings for the Function
 * constructor), then the EvalError. The result carries the use site's type
 * (the throw always fires, so the value is never observed).
 *
 * `f.constructor(...)` on a function VALUE is the one spelling whose answer
 * the program can change: a function it gave its own `constructor` property
 * calls that one, and a nullish `f` throws the property-read TypeError
 * before an argument runs. A type cannot prove either away (a callable
 * return-type annotation hides the write, and the receiver may be
 * undefined), so the read and the call go through the checked-dynamic
 * property table, which decides on the value. Only values that cannot take
 * that tier keep the static refusal below. */
export function lowerCodeGenerationCall(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.NewExpression,
  kind: "eval" | "Function",
): IrExpr {
  const loc = locOf(expr);
  const stmts: IrStmt[] = [];
  // `f.constructor(...)` evaluates `f` first (bracketed to find the callee).
  const receiverNode = functionConstructorReceiverOf(lowerer, expr.expression);
  if (receiverNode !== null) {
    const receiver = lowerer.lowerExpr(receiverNode);
    const dispatched = lowerConstructorMember(lowerer, expr, receiverNode, receiver);
    if (dispatched !== null) return dispatched;
    stmts.push({ kind: "exprStmt", expr: receiver, loc: locOf(receiverNode) });
  }
  for (const operand of indirectEvalPrefix(expr.expression)) {
    // The operands are evaluated for their effects and discarded; a unit
    // value (`void 0` in `(void 0, eval)(...)`) has no standalone IR value,
    // so it lowers as a statement, which discards it exactly.
    stmts.push(lowerer.lowerExprStatement(operand));
  }
  const argNodes = expr.arguments?.nodes ?? [];
  if (kind === "Function" && argNodes.some((arg) => ts.isSpreadElement(arg))) {
    const spread = lowerFunctionSpreadCall(lowerer, argNodes, loc);
    if (spread !== null) {
      const type = useSiteType(lowerer, expr);
      return {
        kind: "seqExpr",
        stmts: [...stmts, { kind: "exprStmt", expr: spread, loc }],
        result: nodeThrowExpr(6, "", CODE_GENERATION_DISALLOWED, type, loc),
        type,
        loc,
      };
    }
  }
  for (const arg of argNodes) {
    if (ts.isSpreadElement(arg)) {
      lowerer.noLowering(
        `${kind === "eval" ? "eval" : "the Function constructor"} with spread arguments`,
        arg,
        "code generation from strings throws EvalError in compiled programs, as under node --disallow-code-generation-from-strings; pass the arguments directly",
      );
    }
    const value = lowerer.lowerExpr(arg);
    const argLoc = locOf(arg);
    if (kind === "Function" && !isPrimitiveIrType(value.type)) {
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.toStringCoerce",
          args: [lowerer.coerceToExpected(value, DYN)],
          type: STRING,
          loc: argLoc,
        },
        loc: argLoc,
      });
    } else {
      stmts.push({ kind: "exprStmt", expr: value, loc: argLoc });
    }
  }
  const type = useSiteType(lowerer, expr);
  const refusal = nodeThrowExpr(6, "", CODE_GENERATION_DISALLOWED, type, loc);
  return stmts.length === 0 ? refusal : { kind: "seqExpr", stmts, result: refusal, type, loc };
}

/** The arguments of a `return this` probe: exactly one string literal (or a
 * template literal with no substitutions) whose body is `return this`, which
 * Node parses as a sloppy-mode function returning its receiver. The V8 idiom
 * every bundler's glue uses to reach the global object, and the one Function
 * body whose answer is a value rather than generated code. */
function isReturnThisBody(argNodes: readonly ts.Expression[]): boolean {
  if (argNodes.length !== 1) return false;
  const only = argNodes[0]!;
  const text = ts.isStringLiteral(only)
    ? only.text
    : ts.isNoSubstitutionTemplateLiteral(only)
      ? only.text
      : null;
  if (text === null) return false;
  const body = text.trim().replace(/;$/, "").trim();
  return body === "return this";
}

/** The one Function-probe use scriptc answers as a value: the receiver-free
 * immediate call `Function("return this")()` (and its `new` spelling), which
 * every bundler's glue writes to reach the global object. Node answers the
 * global object there, and the body names no code to generate, so the call
 * lowers to the global object itself.
 *
 * Every other use keeps the refusal: a probe whose result escapes (stored,
 * passed, put in an object) is a function value scriptc has no representation
 * for, and a caller's own receiver is the one answer that differs from the
 * global object, so those stay Node's EvalError under
 * --disallow-code-generation-from-strings rather than a wrong value. Null for
 * those uses and for every body that is not the probe.
 *
 * The callee has to be the global `Function` itself, spelled as a name or a
 * member read. A `<function>.constructor` spelling reaches the same
 * constructor through a receiver the program can give its own `constructor`
 * and through a read that can run a getter, so that spelling keeps the
 * ordinary code-generation lowering, which evaluates the receiver and reads
 * the property at run time; a computed callee such as
 * `(typeof process === "object" ? Function : Object)` is a call of whatever
 * the program computed, and keeps the refusal too. */
export function lowerReturnThisProbeCall(lowerer: Lowerer, expr: ts.CallExpression): IrExpr | null {
  let callee: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  const probe = ts.isCallExpression(callee) || ts.isNewExpression(callee) ? callee : null;
  if (probe === null) return null;
  let spelling: ts.Expression = probe.expression;
  while (ts.isParenthesizedExpression(spelling)) spelling = spelling.expression;
  if (!ts.isIdentifier(spelling) && !ts.isPropertyAccessExpression(spelling)) return null;
  if (stdlibGlobalNameOf(lowerer, spelling) !== "Function") return null;
  if (!isReturnThisBody(probe.arguments?.nodes ?? [])) return null;
  // A spread argument hands the whole call to the ordinary spread lowering,
  // which refuses it. Decide that before lowering any argument: the probe's
  // own lowering is discarded when it declines, so lowering first and asking
  // later would lower every argument twice.
  if (expr.arguments.nodes.some((arg) => ts.isSpreadElement(arg))) return null;
  const loc = locOf(expr);
  // The probe function ignores its arguments, but Node evaluates them before
  // it answers, so they keep their effects and their order.
  const stmts: IrStmt[] = expr.arguments.nodes.map((arg) => lowerer.lowerExprStatement(arg));
  const value = lowerGlobalObjectValue(lowerer, expr, loc);
  return stmts.length === 0
    ? value
    : { kind: "seqExpr", stmts, result: value, type: value.type, loc };
}

/** `<function>.constructor(...)` and `new <function>.constructor(...)` on a
 * value that crosses into the checked-dynamic tier: the property read
 * decides at run time. The receiver is evaluated once into a hidden slot,
 * the read happens before the arguments (so a nullish receiver throws Node's
 * TypeError first), and the value the read answers is called, or
 * constructed, as JavaScript calls or constructs it — a function's own
 * `constructor` property wins. Null for a receiver whose dynamic form the
 * runtime does not answer this way — a class object, a stdlib global, a type
 * without a dynamic form — which keeps the static refusal. */
function lowerConstructorMember(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.NewExpression,
  receiverNode: ts.Expression,
  receiver: IrExpr,
): IrExpr | null {
  if (stdlibGlobalNameOf(lowerer, receiverNode) !== null) return null;
  if (!dynamicFunctionValueType(lowerer, receiver.type)) return null;
  const loc = locOf(expr);
  const slot = lowerer.declareHiddenLocal("%constructorReceiver", DYN);
  const value: IrExpr = { kind: "varRef", localId: slot.id, type: DYN, loc };
  const member: IrExpr = {
    kind: "dynKeyGet",
    value,
    key: strLit("constructor", loc),
    type: DYN,
    loc,
  };
  const calleeName = v8CalleeText(expr.expression);
  const argNodes = expr.arguments?.nodes ?? [];
  let result: IrExpr;
  if (ts.isCallExpression(expr)) {
    if (argNodes.some((arg) => ts.isSpreadElement(arg))) {
      const spread = lowerSpreadArgsCall(lowerer, expr, member, loc);
      if (spread === null || spread.kind !== "dynCall") return null;
      result = { ...spread, receiver: value, calleeName };
    } else {
      result = {
        kind: "dynCall",
        callee: member,
        receiver: value,
        calleeName,
        args: argNodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
        type: DYN,
        loc,
      };
    }
  } else if (!argNodes.some((arg) => ts.isSpreadElement(arg))) {
    result = checkedClassConstruction(
      lowerer,
      member,
      argNodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
      loc,
      calleeName,
    );
  } else {
    // A runtime-length spread determines the argument list before the
    // construction check runs. The read still happens first, so a nullish
    // receiver throws before any argument evaluates. The packed construction
    // helper carries the classes' dispatch, so a value the program made
    // `constructor` constructs the class it names instead of reaching the
    // runtime's untyped constructor path.
    const memberSlot = lowerer.declareHiddenLocal("%constructorMember", DYN);
    const { stmts, pack } = dynArgumentPack(lowerer, argNodes, loc, { blame: expr });
    result = {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: memberSlot.id, init: member, loc }, ...stmts],
      result: checkedClassConstructionPacked(
        lowerer,
        varRef(memberSlot.id, DYN, loc),
        pack(),
        loc,
        calleeName,
      ),
      type: DYN,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "varDecl",
        localId: slot.id,
        init: lowerer.coerceToExpected(receiver, DYN),
        loc: locOf(receiverNode),
      },
    ],
    result,
    type: DYN,
    loc,
  };
}

/** A value the checked-dynamic property table answers `constructor` on as a
 * function value: a boxed closure, or an undefined-armed union of them. */
function dynamicFunctionValueType(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "func" || type.kind === "dyn") return lowerer.dynConvertible(type);
  if (type.kind !== "union") return false;
  const def = lowerer.unions.get(type.unionId);
  return (
    def !== undefined &&
    lowerer.dynConvertible(type) &&
    def.arms.every(
      (arm) =>
        arm.kind === "func" ||
        arm.kind === "dyn" ||
        arm.kind === "undefinedT" ||
        arm.kind === "nullT",
    )
  );
}

/** `new Function(...parts)` and `Function(a, ...rest)`: the arguments,
 * spread operands flattened as any call of an untyped function flattens
 * them, reach the constructor's value, which converts each to a string in
 * order and throws. Null when an argument has no untyped form. */
function lowerFunctionSpreadCall(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  loc: SrcLoc,
): IrExpr | null {
  const args: IrExpr[] = [];
  const spreads: { arg: number; what: string }[] = [];
  for (const [index, arg] of argNodes.entries()) {
    const node = ts.isSpreadElement(arg) ? arg.expression : arg;
    const value = tryLowerExpression(lowerer, node);
    if (value === null) return null;
    if (value.type.kind !== "dyn" && !lowerer.dynConvertible(value.type)) return null;
    args.push(lowerer.coerceToExpected(value, DYN));
    if (ts.isSpreadElement(arg)) spreads.push({ arg: index, what: ts.getTextOfNode(node) });
  }
  return {
    kind: "dynCall",
    callee: functionConstructorValue(lowerer, loc),
    calleeName: "Function",
    args,
    spreads,
    type: DYN,
    loc,
  };
}

/** The Function constructor as a value that receives every argument: each
 * converts to a string in order, with the conversion any single argument
 * gets (an object's own toString runs, and its exception leaves before the
 * refusal), then the EvalError. */
function functionConstructorValue(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  // A `%dyn.` helper: generated code, which the likely-hot report leaves out.
  const name = "%dyn.FunctionConstructor";
  if (lowerer.liftedFnNamed(name) === undefined) {
    const values = varRef("values", DYN, loc);
    const index = varRef("index", F64, loc);
    const number = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    lowerer.liftedFns.push({
      name,
      params: [
        { localId: "first", name: "first", type: DYN },
        { localId: "values", name: "values", type: DYN },
      ],
      locals: [
        { id: "first", name: "first", type: DYN, mutable: false },
        { id: "values", name: "values", type: DYN, mutable: false },
        { id: "index", name: "index", type: F64, mutable: true },
      ],
      returnType: DYN,
      body: [
        { kind: "varDecl", localId: "index", init: number(0), loc },
        {
          kind: "while",
          cond: {
            kind: "bin",
            op: "<",
            left: index,
            right: {
              kind: "dynCheck",
              value: {
                kind: "dynKeyGet",
                value: values,
                key: strLit("length", loc),
                type: DYN,
                loc,
              },
              type: F64,
              loc,
            },
            type: BOOL,
            loc,
          },
          loc,
          body: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "dyn.toStringCoerce",
                args: [
                  {
                    kind: "dynKeyGet",
                    value: values,
                    key: lowerer.coerceToExpected(index, DYN),
                    type: DYN,
                    loc,
                  },
                ],
                type: STRING,
                loc,
              },
              loc,
            },
            {
              kind: "assign",
              localId: "index",
              value: { kind: "bin", op: "+", left: index, right: number(1), type: F64, loc },
              loc,
            },
          ],
        },
        {
          kind: "exprStmt",
          expr: nodeThrowExpr(6, "", CODE_GENERATION_DISALLOWED, F64, loc),
          loc,
        },
        { kind: "return", value: dynUndefinedExpr(loc), loc },
      ],
      loc,
    });
  }
  return {
    kind: "dynFrom",
    value: {
      kind: "closure",
      fnName: name,
      captures: [],
      type: { kind: "func", params: [DYN], ret: DYN, rest: true, argumentsAll: true },
      loc,
    },
    fnName: "Function",
    type: DYN,
    loc,
  };
}

function isPrimitiveIrType(t: IrType): boolean {
  return (
    t.kind === "string" ||
    t.kind === "f64" ||
    t.kind === "bool" ||
    t.kind === "void" ||
    t.kind === "bigint"
  );
}

function useSiteType(lowerer: Lowerer, expr: ts.Expression): IrType {
  // The Function interface has no mapping (mapping it would fence): the
  // constructed value is checked-dynamic in JavaScript, and a typed dummy
  // elsewhere — the throw always fires first.
  const type = lowerer.typeOf(expr);
  const symbol = type.getSymbol();
  if (
    symbol !== undefined &&
    ts.symbolName(symbol) === "Function" &&
    lowerer.isStdlibSymbol(symbol)
  ) {
    return isJsSourceFile(ts.getSourceFileOfNode(expr)) ? DYN : F64;
  }
  const mapped = lowerer.mapTypeOf(type);
  if (
    mapped &&
    mapped.kind !== "void" &&
    mapped.kind !== "func" &&
    !lowerer.typeNamesUnregisteredClass(mapped)
  ) {
    return mapped;
  }
  return ambientUndefReadType(lowerer, expr) ?? contextualUndefReadType(lowerer, expr) ?? F64;
}
