import { dynUndefinedExpr } from "../../ir/build.js";
import { InternalCompilerError } from "../../errors.js";
/* Generator lowering: yield / yield* expressions, the consumer surface
 * (.next/.return/.throw → genResume), and the for-of-over-generator
 * desugar. The design: a generator body is an ordinary
 * compiled function on a fiber created suspended; the consumer resumes it
 * synchronously and every resume answers the interned IteratorResult
 * record genResultRecord builds — one shape per channel pair, shared with
 * mapType's IteratorResult alias mapping so unannotated `const r =
 * g.next()` binds and reads flow. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import {
  BOOL,
  DYN,
  isRefCounted,
  type IrExpr,
  type IrStmt,
  type IrType,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  isUnitType,
  typeEquals,
} from "../../ir/ir.js";
import { locOf } from "../program.js";
import { mayResolveThroughThen } from "./promise-resolution.js";
import { genResultRecord } from "../type-mapper.js";
import { forOfVarTarget, lowerDestructuringAssign } from "./lower-stmts.js";
import {
  lowerAsyncDelegation,
  lowerBuiltinDelegation,
  lowerCheckedDelegation,
} from "./generator-delegation.js";

export type GenType = IrType & { kind: "generator" };

/** The interned IteratorResult record of a generator type (never null for
 * a MAPPED generator — mapType required it to intern). */
export function resultRecordOf(lowerer: Lowerer, genT: GenType): IrType & { kind: "record" } {
  const rec = genResultRecord(genT.yieldT, genT.retT, lowerer.shapes, lowerer.unions);
  if (!rec)
    throw new InternalCompilerError("lowerer bug: mapped generator without a result record");
  return rec;
}

/** The undefined value coerced into a yield/return channel — `yield;`,
 * `.return()`'s absent argument evaluated as a value. Null when the
 * channel cannot hold undefined. */
function channelUndefined(lowerer: Lowerer, channel: IrType, loc: SrcLoc): IrExpr | null {
  if (channel.kind === "dyn") {
    return dynUndefinedExpr(loc);
  }
  if (channel.kind === "union") return lowerer.wrappedUndefined(channel, loc);
  return null;
}

/** `yield e` / `yield;` — only inside a generator body the signature
 * collection accepted (lowerer.ctx.generator carries the channels). */
export function lowerYield(lowerer: Lowerer, expr: ts.YieldExpression): IrExpr {
  const loc = locOf(expr);
  const gen = lowerer.ctx.generator;
  if (!gen) {
    // A yield in a body this compiler did not lower as a generator (for
    // example a comptime callback) — the blanket fence.
    lowerer.unsupported("SC1071", expr);
  }
  if (expr.asteriskToken) {
    return lowerYieldStar(lowerer, expr);
  }
  let value: IrExpr;
  let awaited = false;
  if (expr.expression) {
    const raw = lowerer.lowerExpr(expr.expression);
    if (lowerer.ctx.isAsync && raw.type.kind === "promise") {
      const awaitedValue: IrExpr = {
        kind: "awaitExpr",
        value: raw,
        type: raw.type.inner,
        loc: raw.loc,
      };
      // An awaited promise typed `Promise<never>` never fulfills: its
      // rejection is the whole of its evaluation, and it reaches the
      // consumer with the reason's identity. Marking the await `never`
      // makes the coercion into a valued channel produce the unreachable
      // trap instead of an SC1090 void-value fence, which would replace the
      // operand's own rejection with a compiler error.
      if (awaitedTypeIsNever(lowerer, expr.expression)) lowerer.neverValued.add(awaitedValue);
      value = lowerer.coerceInto(expr.expression, awaitedValue, gen.yieldT);
      // AsyncGeneratorYield itself awaits its operand. The explicit IR
      // await above performs that one required hop; the runtime must settle
      // in the same continuation instead of inserting another.
      awaited = true;
    } else if (
      lowerer.ctx.isAsync &&
      raw.type.kind === "dyn" &&
      mayResolveThroughThen(lowerer, lowerer.typeOf(expr.expression))
    ) {
      // A checked-dynamic operand may hold a promise, which the yield's
      // await settles first: its fulfillment is the yielded value and its
      // rejection throws here. Any other value takes the same one turn.
      value = lowerer.coerceInto(
        expr.expression,
        { kind: "libCall", fn: "async.awaitDyn", args: [raw], type: DYN, loc: raw.loc },
        gen.yieldT,
      );
      awaited = true;
    } else {
      value = lowerer.coerceInto(expr.expression, raw, gen.yieldT);
    }
  } else {
    const u = channelUndefined(lowerer, gen.yieldT, loc);
    if (!u) {
      lowerer.unsupported(
        "SC1071",
        expr,
        `a bare 'yield;' on a '${lowerer.fmt(gen.yieldT)}' yield channel (it would yield undefined — yield a value)`,
      );
    }
    value = u;
  }
  // An undefined next-channel means the resumed value is always undefined:
  // the expression is void (statement position; the checker types reads of
  // it undefined, whose uses fence downstream).
  const type = gen.nextT.kind === "undefinedT" ? VOID : gen.nextT;
  // A VOID yield channel is the `never` sentinel ("a generator that never
  // yields"): every operand is a `never` value, so evaluating it abandons
  // the generator and the suspension is unreachable. Emitting the yield
  // would store a void operand (rc:void) — evaluate the operand for its
  // effects instead and end in the unreachable trap, the same shape a
  // `never` call takes in a value position.
  if (gen.yieldT.kind === "void")
    return lowerer.divergentValue(
      value,
      // A valueless next channel (`.next()` resumes with undefined) has no
      // storage form; the trap's dead result rides dyn, which any use of
      // the yield expression (a read of `undefined`) coerces from.
      type.kind === "void" ? DYN : type,
      "unreachable: a yield on a 'never' channel produced a value — please report this",
    );
  return { kind: "yieldExpr", value, ...(awaited ? { awaited: true as const } : {}), type, loc };
}

/** Whether the awaited type of `node` is `never` (a promise that can only
 * reject). */
function awaitedTypeIsNever(lowerer: Lowerer, node: ts.Expression): boolean {
  const operandTs = lowerer.typeOf(node);
  const awaitedTs = lowerer.checker.getAwaitedType(operandTs) ?? operandTs;
  return (awaitedTs.flags & ts.TypeFlags.Never) !== 0;
}

/** Whether `expression` is a call to, or a binding of, a JavaScript
 * generator whose body carries a widened value (its declared channels do
 * not describe what it yields or returns). */
export function isWidenedGeneratorReference(lowerer: Lowerer, expression: ts.Expression): boolean {
  let value: ts.Expression = expression;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  let callee: ts.Expression;
  if (ts.isCallExpression(value)) {
    callee = value.expression;
  } else if (ts.isIdentifier(value)) {
    const binding = lowerer.checker.getSymbolAtLocation(value)?.valueDeclaration;
    if (
      binding === undefined ||
      !ts.isVariableDeclaration(binding) ||
      binding.initializer === undefined
    )
      return false;
    let initializer: ts.Expression = binding.initializer;
    while (ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
    if (!ts.isCallExpression(initializer)) return false;
    callee = initializer.expression;
  } else {
    return false;
  }
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (!ts.isIdentifier(callee)) return false;
  const target = lowerer.checker.getSymbolAtLocation(callee)?.valueDeclaration;
  if (target === undefined) return false;
  const fn: ts.SignatureDeclaration | undefined =
    ts.isFunctionDeclaration(target) ||
    ts.isFunctionExpression(target) ||
    ts.isMethodDeclaration(target)
      ? target
      : ts.isVariableDeclaration(target) &&
          target.initializer !== undefined &&
          (ts.isArrowFunction(target.initializer) || ts.isFunctionExpression(target.initializer))
        ? target.initializer
        : undefined;
  return (
    fn !== undefined &&
    lowerer.jsWidenedReturnDecls.has(fn) &&
    (fn as ts.FunctionLikeDeclaration).asteriskToken !== undefined
  );
}

/** Whether `expression` is a call to, or a binding of, a generator whose body
 * returns a widened value: the completion step's IteratorResult carries that
 * value through a declared return channel that cannot hold it. */
export function isWidenedReturnGeneratorReference(
  lowerer: Lowerer,
  expression: ts.Expression,
): boolean {
  let value: ts.Expression = expression;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  let callee: ts.Expression;
  if (ts.isCallExpression(value)) {
    callee = value.expression;
  } else if (ts.isIdentifier(value)) {
    const binding = lowerer.checker.getSymbolAtLocation(value)?.valueDeclaration;
    if (
      binding === undefined ||
      !ts.isVariableDeclaration(binding) ||
      binding.initializer === undefined
    )
      return false;
    let initializer: ts.Expression = binding.initializer;
    while (ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
    if (!ts.isCallExpression(initializer)) return false;
    callee = initializer.expression;
  } else {
    return false;
  }
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (!ts.isIdentifier(callee)) return false;
  const target = lowerer.checker.getSymbolAtLocation(callee)?.valueDeclaration;
  if (target === undefined) return false;
  const fn: ts.SignatureDeclaration | undefined =
    ts.isFunctionDeclaration(target) ||
    ts.isFunctionExpression(target) ||
    ts.isMethodDeclaration(target)
      ? target
      : ts.isVariableDeclaration(target) &&
          target.initializer !== undefined &&
          (ts.isArrowFunction(target.initializer) || ts.isFunctionExpression(target.initializer))
        ? target.initializer
        : undefined;
  return fn !== undefined && lowerer.jsWidenedGeneratorReturnDecls.has(fn);
}

/** `g.next(v)` / `g.return(v)` / `g.throw(e)` on a generator-typed
 * receiver → genResume. Null when this is not that call (the dispatch
 * chain moves on). */
export function lowerGenMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const name = access.name.text;
  if (name !== "next" && name !== "return" && name !== "throw") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "generator") return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.unsupported("SC1090", call, "spread arguments");
  }
  // Iterator helpers and the built-in iterators have no throw method; an
  // iterator-typed value may hold one, so only a generator's own member
  // lowers.
  if (name === "throw" && !isGeneratorMember(lowerer, access)) {
    lowerer.noLowering(
      `${lowerer.checker.typeToString(lowerer.typeOf(access.expression))}.throw`,
      call,
      "throw() lowers on values typed as generators (iterator helpers and built-in iterators have no throw method)",
    );
  }
  const loc = locOf(call);
  const gen = lowerer.lowerExpr(access.expression);
  if (gen.type.kind !== "generator") return null;
  const genT = gen.type;
  const recT = resultRecordOf(lowerer, genT);
  const resultT: IrType = genT.async ? { kind: "promise", inner: recT } : recT;
  const argNode = call.arguments.nodes[0];
  let arg: IrExpr | null = null;
  if (name === "next") {
    if (argNode === undefined) {
      if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
        lowerer.unsupported(
          "SC1071",
          call,
          `a valueless .next() on a '${lowerer.fmt(genT.nextT)}' next channel (it would deliver undefined into a typed yield — pass .next(value))`,
        );
      }
      arg = null; // the runtime sends undefined
    } else if (genT.nextT.kind === "undefinedT") {
      // `.next(undefined)` on a valueless channel: the literal is a no-op;
      // anything effectful has no evaluate-then-drop slot here.
      const lowered = lowerer.lowerExpr(argNode);
      if (lowered.kind !== "unitLit") {
        lowerer.unsupported(
          "SC1071",
          call,
          ".next(value) on a generator that never reads resumed values (call .next() with no argument)",
        );
      }
      arg = null;
    } else {
      arg = lowerer.lowerExprExpecting(argNode, genT.nextT);
    }
  } else if (name === "return") {
    if (argNode === undefined) {
      arg = null; // undefined done-value
    } else if (genT.retT.kind === "void") {
      lowerer.unsupported(
        "SC1071",
        call,
        ".return(value) on a generator whose return type carries no value (call .return() with no argument)",
      );
    } else {
      arg = lowerer.lowerExprExpecting(argNode, genT.retT);
    }
  } else {
    if (argNode === undefined) {
      lowerer.unsupported(
        "SC1071",
        call,
        ".throw() with no argument (Node would throw undefined into the generator — pass the error)",
      );
    }
    arg = lowerer.lowerExpr(argNode);
    // A Date throws as its checked-dynamic handle, the same Date object
    // (the throw statement's rule).
    if (arg.type.kind === "date") arg = lowerer.coerceToExpected(arg, DYN);
    if (arg.type.kind === "void" || arg.type.kind === "caught" || isUnitType(arg.type)) {
      lowerer.unsupported(
        "SC1090",
        argNode,
        `.throw() of a '${lowerer.fmt(arg.type)}' value (throw numbers, strings, booleans, or Error instances)`,
      );
    }
  }
  return { kind: "genResume", mode: name, gen, arg, type: resultT, loc };
}

/** Whether `access` names a member the lib declares on Generator or
 * AsyncGenerator itself. */
function isGeneratorMember(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  const member = lowerer.checker.getSymbolAtLocation(access.name);
  return (
    member !== undefined &&
    member.declarations.some(
      (d) =>
        ts.isInterfaceDeclaration(d.parent) &&
        (d.parent.name.text === "Generator" || d.parent.name.text === "AsyncGenerator") &&
        lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
    )
  );
}

/** Extraction of a suspended resume's yield value out of the result
 * record's V slot, typed back to the yield channel: V IS the channel for
 * dyn (and for a union channel already equal to V); a non-union channel
 * narrows to its arm (sound by construction — done was just tested
 * false, so the slot holds a yield-channel value); a union channel
 * re-tags through the retag helper with the non-channel arms marked
 * trappable (the same proved-away contract, proved here by the desugar's
 * own done test). Null when no extraction exists. */
export function extractIteratorValue(
  lowerer: Lowerer,
  yieldT: IrType,
  valueT: IrType,
  read: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  const yt = yieldT;
  if (valueT.kind === "dyn") {
    // The dyn channel: V IS the value. A concrete channel beside a dyn
    // one checks back to its type (it holds one: done was tested).
    return yt.kind === "dyn" ? read : lowerer.coerceToExpected(read, yt);
  }
  if (valueT.kind !== "union") return null;
  if (typeEquals(valueT, yt)) return read;
  if (yt.kind !== "union") {
    const tag = lowerer.armTag(valueT.unionId, yt);
    if (tag < 0) return null;
    return { kind: "unionNarrow", unionId: valueT.unionId, tag, value: read, type: yt, loc };
  }
  const vDef = lowerer.unions.get(valueT.unionId);
  if (!vDef) return null;
  const trappable = new Set<number>();
  vDef.arms.forEach((arm, i) => {
    if (lowerer.armTag(yt.unionId, arm) < 0) trappable.add(i);
  });
  const helper = lowerer.unionRetagHelper(valueT.unionId, yt.unionId, loc, trappable);
  if (!helper) return null;
  return { kind: "call", callee: helper, args: [read], type: yt, loc };
}

/** Whether `node` reads `.value` from an IteratorResult the checker has
 * not narrowed to IteratorYieldResult. A finished generator and a
 * valueless return() answer `{ value: undefined, done: true }` even where
 * the checker types that read as the return channel. */
export function isSettledIteratorValueRead(
  lowerer: Lowerer,
  node: ts.PropertyAccessExpression,
): boolean {
  if (node.name.text !== "value") return false;
  // The member's symbol (batched with the program's symbol queries) rules
  // out every other `.value` before any type query: only the standard
  // IteratorYieldResult/IteratorReturnResult members qualify.
  const member = lowerer.checker.getSymbolAtLocation(node.name);
  if (
    !member ||
    !member.declarations.some(
      (d) =>
        ts.isPropertySignature(d) &&
        ts.isInterfaceDeclaration(d.parent) &&
        (d.parent.name.text === "IteratorYieldResult" ||
          d.parent.name.text === "IteratorReturnResult") &&
        lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
    )
  )
    return false;
  const receiver = lowerer.typeOf(node.expression);
  const stdlib = (sym: ts.Symbol | undefined): boolean =>
    sym !== undefined &&
    sym.declarations.some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) &&
        lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
    );
  const alias = receiver.getAliasSymbol();
  const symbol = receiver.getSymbol();
  if (
    !(alias !== undefined && ts.symbolName(alias) === "IteratorResult" && stdlib(alias)) &&
    !(symbol !== undefined && ts.symbolName(symbol) === "IteratorReturnResult" && stdlib(symbol))
  )
    return false;
  const checked = lowerer.mapTypeOf(lowerer.typeOf(node));
  return (
    checked !== null &&
    checked.kind !== "dyn" &&
    checked.kind !== "void" &&
    !(checked.kind === "union" && lowerer.armTag(checked.unionId, UNDEFINED_T) >= 0)
  );
}

/** A settled IteratorResult `.value` read (isSettledIteratorValueRead)
 * keeps the record slot's undefined arm, as array reads do. Null when
 * this is not such a read. */
export function iteratorResultValueRead(
  lowerer: Lowerer,
  read: IrExpr,
  node: ts.PropertyAccessExpression,
): IrExpr | null {
  if (read.kind !== "recordGet" || read.field !== "value" || read.type.kind !== "union")
    return null;
  if (lowerer.armTag(read.type.unionId, UNDEFINED_T) < 0) return null;
  if (!isSettledIteratorValueRead(lowerer, node)) return null;
  const optional = lowerer.withUndefinedArmOf(lowerer.mapTypeOf(lowerer.typeOf(node))!);
  if (optional?.kind !== "union") return null;
  return extractIteratorValue(lowerer, optional, read.type, read, read.loc);
}

/** Whether the compiler's own drive of `genT` can use the record-free
 * step/value resume modes: a sync generator resumed without a value whose
 * yield channel has an OUT-slot form (number, boolean, or a refcounted
 * value). */
export function stepDrivable(genT: GenType): boolean {
  if (genT.async) return false;
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") return false;
  return hasOutSlot(genT.yieldT);
}

/** Whether a yield channel's values have an OUT-slot form `value` reads. */
function hasOutSlot(yt: IrType): boolean {
  return yt.kind === "f64" || yt.kind === "bool" || isRefCounted(yt);
}

/** `step` and `value` resumes of a generator-typed borrowed read. */
export function genStep(gen: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "genResume", mode: "step", gen, arg: null, type: BOOL, loc };
}
export function genValue(gen: IrExpr & { type: GenType }, loc: SrcLoc): IrExpr {
  return { kind: "genResume", mode: "value", gen, arg: null, type: gen.type.yieldT, loc };
}

export function generatorLoopBinding(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  value: IrExpr,
  valueType: IrType,
): IrStmt[] {
  const loc = locOf(stmt.initializer);
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    let target: ts.Node = stmt.initializer;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (ts.isIdentifier(target)) {
      const writable = lowerer.resolveWritable(target);
      if (!writable) lowerer.rejectUnresolved(target, "assignment to an unresolved loop binding");
      return [
        {
          kind: "assign",
          localId: writable.id,
          value: lowerer.coerceInto(target, value, writable.type),
          loc,
        },
      ];
    }
    if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) {
      const temp = lowerer.declareHiddenLocal("%genValue", valueType);
      const ref: IrExpr = { kind: "varRef", localId: temp.id, type: valueType, loc };
      return [
        { kind: "varDecl", localId: temp.id, init: value, loc },
        lowerDestructuringAssign(lowerer, target, ref, target, loc),
      ];
    }
    lowerer.unsupported("SC1090", stmt.initializer, "for-of assignment to this target");
  }
  const list = stmt.initializer;
  const decl = list.declarations.nodes[0]!;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  // The iterator result uses checked storage when its return channel is
  // unknown. After the done test, restore the declared yield shape for
  // destructuring without exposing the unrelated return value.
  if (
    valueType.kind === "dyn" &&
    (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name))
  ) {
    const declared = lowerer.mapTypeOf(lowerer.typeOf(decl.name));
    if (declared?.kind === "record" || declared?.kind === "array") {
      const converted = lowerer.coerceToExpected(value, declared);
      value = converted;
      valueType = converted.type;
    }
  }
  if (ts.isIdentifier(decl.name)) {
    const varTarget = forOfVarTarget(lowerer, decl);
    const bound = varTarget
      ? lowerer.declareHiddenLocal("%genValue", valueType)
      : lowerer.declareLocal(decl.name, decl.name.text, valueType, isLet);
    const out: IrStmt[] = [{ kind: "varDecl", localId: bound.id, init: value, loc }];
    if (varTarget) {
      out.push({
        kind: "assign",
        localId: varTarget.id,
        value: lowerer.coerceInto(
          decl.name,
          { kind: "varRef", localId: bound.id, type: valueType, loc },
          varTarget.type,
        ),
        loc,
      });
    }
    return out;
  }
  if (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name)) {
    const temp = lowerer.declareHiddenLocal("%genValue", valueType);
    const out: IrStmt[] = [{ kind: "varDecl", localId: temp.id, init: value, loc }];
    lowerer.lowerBindingPattern(
      decl.name,
      () => ({ kind: "varRef", localId: temp.id, type: valueType, loc }),
      valueType,
      isLet,
      out,
    );
    return out;
  }
  lowerer.unsupported("SC1031", decl.name);
}

/** `for (const x of gen)` — the desugared drive:
 *
 *   { const %gof = <iterable>; let %gdone = true;
 *     try {
 *       while (true) {
 *         %gdone = true;
 *         const %gr = %gof.next();          // genResume
 *         if (%gr.done) break;
 *         %gdone = false;
 *         const x = <extract %gr.value>;
 *         <body>
 *       }
 *     } finally {
 *       if (!%gdone) %gof.return();         // IteratorClose
 *     }
 *   }
 *
 * The loop rides a finally region: every exit that leaves the generator
 * unfinished (`break`, a labeled jump past the loop, `return`, a throw
 * from the body or the binding, or the enclosing generator being closed
 * or thrown into at a `yield` inside the body) closes it — its finallys
 * run and the .return() result is discarded. `continue` stays in the
 * loop; exhaustion and a throwing .next() skip the close (Node does not
 * close an iterator whose own step failed). */
export function lowerForOfGenerator(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr & { type: GenType },
  labels?: string[],
): IrStmt {
  if (iterable.type.async) {
    lowerer.unsupported(
      "SC1070",
      stmt.expression,
      "synchronous for-of over an async generator (use 'for await')",
    );
  }
  if (
    ts.isVariableDeclarationList(stmt.initializer) &&
    (stmt.initializer.flags & ts.NodeFlags.Using) !== 0
  ) {
    lowerer.unsupported(
      "SC1090",
      stmt.initializer,
      "'using' declarations (dispose-at-scope-exit semantics)",
    );
  }
  const genT = iterable.type;
  if (genT.yieldT.kind === "void") {
    lowerer.unsupported(
      "SC1090",
      stmt.expression,
      "for-of over a generator that never yields (its element type is never)",
    );
  }
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
    lowerer.unsupported(
      "SC1090",
      stmt.expression,
      `for-of over a generator whose yields expect .next(value) ('${lowerer.fmt(genT.nextT)}' — drive it with .next() calls instead)`,
    );
  }
  const loc = locOf(stmt);
  const recT = resultRecordOf(lowerer, genT);
  const shape = lowerer.shapes.get(recT.shapeId)!;
  const valueT = shape.fields.find((f) => f.name === "value")!.type;
  lowerer.scopes.push(new Map());
  try {
    const g = lowerer.declareHiddenLocal("%gof", genT);
    const done = lowerer.declareHiddenLocal("%gdone", BOOL);
    done.mutable = true;
    const gRef = (): IrExpr => ({ kind: "varRef", localId: g.id, type: genT, loc });
    const setDone = (value: boolean): IrStmt => ({
      kind: "assign",
      localId: done.id,
      value: { kind: "boolLit", value, type: BOOL, loc },
      loc,
    });
    let head: IrStmt[];
    if (stepDrivable(genT)) {
      // The record-free drive: test done, then move the yielded value
      // straight out of the generator.
      head = [
        setDone(true),
        {
          kind: "if",
          cond: genStep(gRef(), loc),
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        setDone(false),
        ...generatorLoopBinding(
          lowerer,
          stmt,
          genValue({ kind: "varRef", localId: g.id, type: genT, loc }, loc),
          genT.yieldT,
        ),
      ];
    } else {
      const r = lowerer.declareHiddenLocal("%gres", recT);
      const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: recT, loc });
      const valueRead: IrExpr = {
        kind: "recordGet",
        obj: rRef(),
        shapeId: recT.shapeId,
        field: "value",
        type: valueT,
        loc,
      };
      const extracted = extractIteratorValue(lowerer, genT.yieldT, valueT, valueRead, loc);
      if (!extracted) {
        lowerer.unsupported(
          "SC1090",
          stmt.expression,
          `for-of over a generator yielding '${lowerer.fmt(genT.yieldT)}' (no per-element extraction exists — drive it with .next() and narrow r.value)`,
        );
      }
      head = [
        setDone(true),
        {
          kind: "varDecl",
          localId: r.id,
          init: { kind: "genResume", mode: "next", gen: gRef(), arg: null, type: recT, loc },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "recordGet",
            obj: rRef(),
            shapeId: recT.shapeId,
            field: "done",
            type: BOOL,
            loc,
          },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        setDone(false),
        ...generatorLoopBinding(lowerer, stmt, extracted, genT.yieldT),
      ];
    }
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: g.id, init: iterable, loc },
        {
          kind: "varDecl",
          localId: done.id,
          init: { kind: "boolLit", value: true, type: BOOL, loc },
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [
            {
              kind: "while",
              cond: { kind: "boolLit", value: true, type: BOOL, loc },
              body: [...head, ...body],
              ...(labels && { labels }),
              loc,
            },
          ],
          catchBody: null,
          catchLocalId: null,
          // IteratorClose: every exit that leaves the generator unfinished
          // closes it — finallys run; the .return() result is dropped, and
          // after a throw from the body an error from the close is too.
          dropFinallyErrors: true,
          finallyBody: [
            {
              kind: "if",
              cond: {
                kind: "unary",
                op: "!",
                operand: { kind: "varRef", localId: done.id, type: BOOL, loc },
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "genResume",
                    mode: "close",
                    gen: gRef(),
                    arg: null,
                    type: VOID,
                    loc,
                  },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** `for await (const x of asyncGen)` — the async sibling of
 * lowerForOfGenerator. Each resume produces Promise<IteratorResult>, so
 * the loop awaits it before testing done and extracting the typed value.
 * Early break awaits `.return()` to run the generator's finally blocks. */
export function lowerForAwaitGenerator(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  iterable: IrExpr & { type: GenType },
  labels?: string[],
): IrStmt {
  if (!iterable.type.async) {
    lowerer.unsupported("SC1070", stmt.expression, "for-await over this synchronous generator");
  }
  if (!lowerer.ctx.isAsync) {
    lowerer.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  if (
    ts.isVariableDeclarationList(stmt.initializer) &&
    (stmt.initializer.flags & ts.NodeFlags.Using) !== 0
  ) {
    lowerer.unsupported(
      "SC1090",
      stmt.initializer,
      "'await using' loop bindings over async generators",
    );
  }
  const genT = iterable.type;
  if (genT.yieldT.kind === "void") {
    lowerer.unsupported(
      "SC1090",
      stmt.expression,
      "for-await over an async generator that never yields",
    );
  }
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
    lowerer.unsupported(
      "SC1090",
      stmt.expression,
      `for-await over an async generator whose yields expect .next(value) ('${lowerer.fmt(genT.nextT)}' — drive it with .next() calls instead)`,
    );
  }
  const loc = locOf(stmt);
  const recT = resultRecordOf(lowerer, genT);
  const promiseT: IrType = { kind: "promise", inner: recT };
  const shape = lowerer.shapes.get(recT.shapeId)!;
  const valueT = shape.fields.find((f) => f.name === "value")!.type;
  lowerer.scopes.push(new Map());
  try {
    const g = lowerer.declareHiddenLocal("%fag", genT);
    // Whether a value has arrived and the body holds the generator open:
    // leaving the loop then (break, return, a throw, or a return() at a
    // yield in the body) closes it, as AsyncIteratorClose does; an
    // exhausted generator and a rejected next() are not closed.
    const active = lowerer.declareHiddenLocal("%fagactive", BOOL);
    active.mutable = true;
    const p = lowerer.declareHiddenLocal("%fagpromise", promiseT);
    const r = lowerer.declareHiddenLocal("%fagresult", recT);
    const gRef = (): IrExpr => ({ kind: "varRef", localId: g.id, type: genT, loc });
    const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: recT, loc });
    const valueRead: IrExpr = {
      kind: "recordGet",
      obj: rRef(),
      shapeId: recT.shapeId,
      field: "value",
      type: valueT,
      loc,
    };
    const extracted = extractIteratorValue(lowerer, genT.yieldT, valueT, valueRead, loc);
    if (!extracted) {
      lowerer.unsupported(
        "SC1090",
        stmt.expression,
        `for-await over an async generator yielding '${lowerer.fmt(genT.yieldT)}' (no per-element extraction exists)`,
      );
    }
    const setActive = (value: boolean): IrStmt => ({
      kind: "assign",
      localId: active.id,
      value: { kind: "boolLit", value, type: BOOL, loc },
      loc,
    });
    const head: IrStmt[] = [
      setActive(false),
      {
        kind: "varDecl",
        localId: p.id,
        init: { kind: "genResume", mode: "next", gen: gRef(), arg: null, type: promiseT, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: r.id,
        init: {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: p.id, type: promiseT, loc },
          type: recT,
          loc,
        },
        loc,
      },
      {
        kind: "if",
        cond: {
          kind: "recordGet",
          obj: rRef(),
          shapeId: recT.shapeId,
          field: "done",
          type: BOOL,
          loc,
        },
        then: [{ kind: "break", loc }],
        else_: null,
        loc,
      },
      ...generatorLoopBinding(lowerer, stmt, extracted, genT.yieldT),
      setActive(true),
    ];
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement), labels);
    const closePromise: IrExpr = {
      kind: "genResume",
      mode: "return",
      gen: gRef(),
      arg: null,
      type: promiseT,
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: g.id, init: iterable, loc },
        {
          kind: "varDecl",
          localId: active.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [
            {
              kind: "while",
              cond: { kind: "boolLit", value: true, type: BOOL, loc },
              body: [...head, ...body],
              ...(labels && { labels }),
              loc,
            },
          ],
          catchBody: null,
          catchLocalId: null,
          // After a throw, an error from closing the generator is dropped.
          dropFinallyErrors: true,
          finallyBody: [
            {
              kind: "if",
              cond: { kind: "varRef", localId: active.id, type: BOOL, loc },
              then: [
                {
                  kind: "exprStmt",
                  expr: { kind: "awaitExpr", value: closePromise, type: recT, loc },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** Statement-position `yield* e;` — the forwarding loop:
 *
 *   { const %dele = <e>; let %dr = delegate(%dele);
 *     while (!%dr.done) { %dr = delegate(%dele, <yield %dr.value>); } }
 *
 * The inner yield value re-yields out of the OUTER generator (coerced
 * across the channels); the consumer's `.next(v)`, `.return(v)`, and
 * `.throw(e)` forward into the delegate; the delegate's return value is
 * this statement's dropped result. Null when this is not a yield*
 * statement. */
export function lowerYieldStarStatement(lowerer: Lowerer, expr: ts.Expression): IrStmt | null {
  if (!ts.isYieldExpression(expr) || expr.asteriskToken === undefined) return null;
  return { kind: "exprStmt", expr: lowerYieldStar(lowerer, expr), loc: locOf(expr) };
}

function lowerYieldStar(lowerer: Lowerer, expr: ts.YieldExpression): IrExpr {
  const gen = lowerer.ctx.generator;
  if (!gen) lowerer.unsupported("SC1071", expr);
  if (!expr.expression) lowerer.unsupported("SC1071", expr, "'yield*' with no operand");
  // An async generator delegates through the async iterator protocol: a
  // compiled async generator operand crosses as its checked capsule.
  if (lowerer.ctx.isAsync) {
    const source = lowerer.lowerExpr(expr.expression);
    const delegate =
      source.kind === "dynCheck" && source.value.type.kind === "dyn" ? source.value : source;
    if (delegate.type.kind === "dyn" || lowerer.dynConvertible(delegate.type))
      return lowerAsyncDelegation(lowerer, expr, lowerer.coerceToExpected(delegate, DYN));
    lowerer.unsupported(
      "SC1071",
      expr,
      "'yield*' in async generators over this operand (use 'for await' and yield each value explicitly)",
    );
  }
  const loc = locOf(expr);
  // An array literal operand builds as its own array type: the yield*
  // context would otherwise type it by the generator.
  let operand: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  const literalT = ts.isArrayLiteralExpression(operand)
    ? lowerer.mapTypeOf(lowerer.typeOf(operand))
    : null;
  const lowered =
    literalT?.kind === "array"
      ? lowerer.lowerExprExpecting(expr.expression, literalT)
      : lowerer.lowerExpr(expr.expression);
  const delegate =
    lowered.kind === "dynCheck" && lowered.value.type.kind === "dyn" ? lowered.value : lowered;
  if (
    (delegate.type.kind === "record" ||
      delegate.type.kind === "func" ||
      delegate.type.kind === "union") &&
    lowerer.dynConvertible(delegate.type)
  ) {
    return lowerCheckedDelegation(lowerer, expr, lowerer.coerceToExpected(delegate, DYN));
  }
  if (
    delegate.type.kind === "dyn" ||
    delegate.type.kind === "object" ||
    delegate.type.kind === "classval"
  )
    return lowerCheckedDelegation(lowerer, expr, delegate);
  if (
    delegate.type.kind === "array" ||
    delegate.type.kind === "string" ||
    delegate.type.kind === "map" ||
    delegate.type.kind === "set"
  )
    return lowerBuiltinDelegation(lowerer, expr, delegate);
  if (delegate.type.kind !== "generator") {
    lowerer.unsupported(
      "SC1071",
      expr,
      `'yield*' over '${lowerer.fmt(delegate.type)}' (generators, arrays, strings, Sets, Maps and iterator objects have a lowering — spell out the loop for other iterables)`,
    );
  }
  const dT = delegate.type;
  if (dT.async) lowerer.unsupported("SC1071", expr, "'yield*' over an async generator");
  if (
    dT.nextT.kind !== "undefinedT" &&
    dT.nextT.kind !== "dyn" &&
    !typeEquals(dT.nextT, gen.nextT)
  ) {
    lowerer.unsupported(
      "SC1071",
      expr,
      `'yield*' into a '${lowerer.fmt(dT.nextT)}' next channel from a '${gen.nextT.kind === "undefinedT" ? "undefined" : lowerer.fmt(gen.nextT)}' one (the consumer's .next(v) cannot forward across these channels)`,
    );
  }
  const recT = resultRecordOf(lowerer, dT);
  const shape = lowerer.shapes.get(recT.shapeId)!;
  const valueT = shape.fields.find((f) => f.name === "value")!.type;
  lowerer.scopes.push(new Map());
  try {
    const d = lowerer.declareHiddenLocal("%dele", dT);
    const dRef = (): IrExpr => ({ kind: "varRef", localId: d.id, type: dT, loc });
    // The re-yield: the delegate's value coerced into the outer yield
    // channel. The delegate resume that follows passes the consumer's
    // next(v), return(v), or throw(e) on to the delegate.
    const reYield = (value: IrExpr): IrExpr => ({
      kind: "yieldExpr",
      value:
        typeEquals(dT.yieldT, gen.yieldT) && typeEquals(value.type, gen.yieldT)
          ? value
          : lowerer.coerceInto(expr.expression!, value, gen.yieldT),
      delegated: true,
      type: VOID,
      loc,
    });
    const drive = (arg: IrExpr | null, type: IrType): IrExpr => ({
      kind: "genResume",
      mode: "delegate",
      gen: dRef(),
      arg,
      type,
      loc,
    });
    const retT = dT.retT;
    // A `never` delegate channel (the VOID sentinel) yields nothing to
    // re-yield: the drive runs the delegate for its steps and its thrown
    // error alone. Any other channel needs an OUT-slot value to re-yield.
    const neverYields = dT.yieldT.kind === "void";
    if (
      (hasOutSlot(dT.yieldT) || neverYields) &&
      (retT.kind === "void" || (hasOutSlot(retT) && retT.kind !== "union" && retT.kind !== "dyn"))
    ) {
      // Drive the delegate record-free, re-yielding each value as it is
      // taken; a valued completion moves out of the delegate last.
      const done = lowerer.declareHiddenLocal("%ddone", BOOL);
      done.mutable = true;
      const result: IrExpr =
        retT.kind === "void"
          ? channelUndefined(lowerer, DYN, loc)!
          : { kind: "genResume", mode: "value", gen: dRef(), arg: null, type: retT, loc };
      const sequence: IrExpr & { kind: "seqExpr" } = {
        kind: "seqExpr",
        result,
        type: result.type,
        loc,
        stmts: [
          { kind: "varDecl", localId: d.id, init: delegate, loc },
          { kind: "varDecl", localId: done.id, init: drive(null, BOOL), loc },
          {
            kind: "while",
            cond: {
              kind: "unary",
              op: "!",
              operand: { kind: "varRef", localId: done.id, type: BOOL, loc },
              type: BOOL,
              loc,
            },
            body: neverYields
              ? [
                  // A non-done step on a `never` channel: the type says the
                  // delegate never yields, so this is unreachable.
                  {
                    kind: "runtimeFence",
                    code: "SC9002",
                    message:
                      "unreachable: a delegate yielded a value into a 'never' channel — please report this",
                    loc,
                  },
                ]
              : [
                  {
                    kind: "assign",
                    localId: done.id,
                    value: drive(
                      reYield(genValue({ kind: "varRef", localId: d.id, type: dT, loc }, loc)),
                      BOOL,
                    ),
                    loc,
                  },
                ],
            loc,
          },
        ],
      };
      // The unfenced fast path never needed the flag; the unreachable-step
      // fence in a `never` body is allowed only in a delegation sequence.
      if (neverYields) sequence.generatorDelegate = true;
      return sequence;
    }
    const r = lowerer.declareHiddenLocal("%dres", recT);
    r.mutable = true;
    const rRef = (): IrExpr => ({ kind: "varRef", localId: r.id, type: recT, loc });
    const valueRead: IrExpr = {
      kind: "recordGet",
      obj: rRef(),
      shapeId: recT.shapeId,
      field: "value",
      type: valueT,
      loc,
    };
    const inner = extractIteratorValue(lowerer, dT.yieldT, valueT, valueRead, loc);
    if (!inner) {
      lowerer.unsupported(
        "SC1071",
        expr,
        `'yield*' over a generator yielding '${lowerer.fmt(dT.yieldT)}' (no per-element extraction exists)`,
      );
    }
    const completed =
      dT.retT.kind === "void"
        ? channelUndefined(lowerer, DYN, loc)!
        : extractIteratorValue(lowerer, dT.retT, valueT, valueRead, loc);
    if (!completed)
      lowerer.unsupported("SC1071", expr, "a delegate whose return channel has no extraction");
    const result =
      dT.retT.kind === "void" ? completed : lowerer.coerceInto(expr, completed, dT.retT);
    // A delegate that was already finished, or that finished a forwarded
    // return() without a value, completes with undefined.
    const undefinedTag = valueT.kind === "union" ? lowerer.armTag(valueT.unionId, UNDEFINED_T) : -1;
    const completion: IrStmt[] =
      undefinedTag >= 0 &&
      dT.retT.kind !== "void" &&
      dT.retT.kind !== "undefinedT" &&
      !(dT.retT.kind === "union" && lowerer.armTag(dT.retT.unionId, UNDEFINED_T) >= 0)
        ? [
            {
              kind: "if",
              cond: {
                kind: "unionIsTag",
                unionId: (valueT as IrType & { kind: "union" }).unionId,
                tag: undefinedTag,
                negated: false,
                value: valueRead,
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "runtimeFence",
                  code: "SC1071",
                  message:
                    "yield* of a generator that completes with undefined through a return type that cannot hold it is not supported",
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ]
        : [];
    const sequence: IrExpr & { kind: "seqExpr" } = {
      kind: "seqExpr",
      result,
      type: result.type,
      loc,
      stmts: [
        { kind: "varDecl", localId: d.id, init: delegate, loc },
        { kind: "varDecl", localId: r.id, init: drive(null, recT), loc },
        {
          kind: "while",
          cond: {
            kind: "unary",
            op: "!",
            operand: {
              kind: "recordGet",
              obj: rRef(),
              shapeId: recT.shapeId,
              field: "done",
              type: BOOL,
              loc,
            },
            type: BOOL,
            loc,
          },
          body: [{ kind: "assign", localId: r.id, value: drive(reYield(inner), recT), loc }],
          loc,
        },
        ...completion,
      ],
    };
    // The fence may leave the sequence (the validator admits it there).
    if (completion.length > 0) sequence.generatorDelegate = true;
    return sequence;
  } finally {
    lowerer.scopes.pop();
  }
}
