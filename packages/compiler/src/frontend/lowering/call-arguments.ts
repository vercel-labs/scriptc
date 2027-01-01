import { keyedHelperName } from "./stable-names.js";
import { forwardedTupleType, pureForwardedValues } from "./typed-arguments.js";
import { dynUndefinedExpr, varRef } from "../../ir/build.js";
import { InternalCompilerError } from "../../errors.js";
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import { AstNode } from "../ts7/ast-node.js";
import type { Lowerer } from "./lowerer.js";
import {
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  arrayOf,
  canBoxFuncIntoDyn,
  canConvertToDyn,
  canDynCheckTo,
  isUnitType,
  typeEquals,
} from "../../ir/ir.js";
import { isJsSourceFile, locOf } from "../program.js";
import { isSafeToDiscard } from "./expressions/evaluation-safety.js";
import { defaultAfterUndefined, lowerStaticallyUndefinedArgument } from "./optional-arguments.js";
import { checkedIterableSpread } from "./checked-iterable-spread.js";
import { type ParamShape } from "./call-signatures.js";
import { arrayValueRead, arrayValueType } from "./array-values.js";
import { buildArrayConversion } from "./coercions/builders.js";
import { lowerArraySpreadItems, lowerArrayValueItems } from "./containers/array-construction.js";
import { restTupleElementTypes, typeKey } from "../type-mapper.js";
import { lowerScalarUnionNumber } from "./coercions/union-number.js";

function fixedTupleSpreadInfo(
  lowerer: Lowerer,
  node: ts.Expression,
): { type: IrType & { kind: "record" }; fields: { name: string; type: IrType }[] } | null {
  const type = forwardedTupleType(lowerer, node) ?? lowerer.mapTypeOf(lowerer.typeOf(node));
  if (type?.kind !== "record") return null;
  const shape = lowerer.shapes.get(type.shapeId);
  if (!shape?.tuple || shape.fields.length === 0) return null;
  return {
    type,
    fields: [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name)),
  };
}

/** `...t` over a provably EMPTY tuple bound to a plain name (`[]`, a rest
 * tuple whose type parameter or `Parameters<F>` resolved to no positions):
 * it contributes no arguments, and reading the name has no effect. */
function emptyTupleSpread(lowerer: Lowerer, node: ts.Expression): boolean {
  let operand = node;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  if (!ts.isIdentifier(operand)) return false;
  const forwarded = forwardedTupleType(lowerer, operand);
  if (forwarded) return forwarded.kind === "array";
  return restTupleElementTypes(lowerer.typeOf(operand), lowerer.typeCtx)?.length === 0;
}

/** A call's arguments as one checked-dynamic array, built in source order
 * into a fresh hidden local: each argument converts to dyn, and a spread
 * contributes the values its iteration yields (holes as undefined).
 * `lowerSpread` lowers a spread's operand; the default lowers it here. */
export function dynArgumentPack(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  loc: SrcLoc,
  options: {
    /** Pre-lowered values pushed before the arguments. */
    leading?: readonly IrExpr[] | undefined;
    blame?: ts.Node | undefined;
    lowerSpread?: (arg: ts.SpreadElement) => IrExpr;
  } = {},
): { stmts: IrStmt[]; pack: () => IrExpr } {
  const blame = options.blame ?? argNodes[0]!;
  const lowerSpread =
    options.lowerSpread ?? ((arg: ts.SpreadElement) => lowerer.lowerExpr(arg.expression));
  const pack = lowerer.declareHiddenLocal("%spreadArgs", DYN);
  const ref = (): IrExpr => ({ kind: "varRef", localId: pack.id, type: DYN, loc });
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: pack.id,
      init: { kind: "dynArrLit", elems: [], type: DYN, loc },
      loc,
    },
  ];
  const push = (value: IrExpr, fn: "dyn.packPush" | "dyn.packPushSpreadIter") => {
    stmts.push({
      kind: "exprStmt",
      expr: { kind: "libCall", fn, args: [ref(), value], type: VOID, loc: value.loc },
      loc: value.loc,
    });
  };
  for (const value of options.leading ?? [])
    push(lowerer.coerceInto(blame, value, DYN), "dyn.packPush");
  const spreads = argNodes.filter(ts.isSpreadElement).length;
  argNodes.forEach((arg, index) => {
    if (!ts.isSpreadElement(arg)) {
      push(lowerer.lowerExprExpecting(arg, DYN), "dyn.packPush");
      return;
    }
    let value = lowerSpread(arg);
    if (value.type.kind === "set") {
      value = {
        kind: "setIntrinsic",
        method: "toArray",
        receiver: value,
        args: [],
        type: arrayOf(value.type.elem),
        loc: value.loc,
      };
    } else if (value.type.kind === "object") {
      value = lowerer.classIteratorDrainCall(value, locOf(arg)) ?? value;
    }
    if (value.type.kind === "array") {
      // Argument iteration materializes holes as present undefined
      // before conversion to the dense checked-dynamic argument pack.
      value = {
        kind: "arrayLit",
        elems: [value],
        spreads: [0],
        type: value.type,
        loc: value.loc,
      };
    }
    value = checkedIterableSpread(lowerer, value, ts.getTextOfNode(arg.expression), loc);
    if (spreads === 1 && index === argNodes.length - 1) {
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.packPushSpread",
          args: [
            ref(),
            value,
            { kind: "strLit", value: ts.getTextOfNode(arg.expression), type: STRING, loc },
          ],
          type: VOID,
          loc,
        },
        loc,
      });
    } else push(value, "dyn.packPushSpreadIter");
  });
  return { stmts, pack: ref };
}

/** The types of the argument slots beyond the `named` parameters the union
 * arms already declare, with the flattening completeArgs performs: a fixed
 * tuple spread contributes each field, an empty tuple contributes none, and
 * a forwarded tuple contributes its values. A union-method helper uses it
 * to pad the parameter list when every implementation declares fewer
 * parameters than the interface method.
 *
 * Null when a spread's length is known only at run time and it begins after
 * the named parameters: there is no compile-time slot to pad, so the call
 * keeps its checked dispatch. */
export function spreadCompletedArgTypes(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  named: number,
): IrType[] | null {
  const tail: IrType[] = [];
  let slot = 0;
  const add = (type: IrType | null): boolean => {
    if (slot >= named) {
      if (type === null) return false;
      tail.push(type);
    }
    slot++;
    return true;
  };
  for (const arg of argNodes) {
    if (!ts.isSpreadElement(arg)) {
      const type = slot >= named ? (lowerer.mapTypeOf(lowerer.typeOf(arg)) ?? DYN) : null;
      if (!add(type)) return null;
      continue;
    }
    if (emptyTupleSpread(lowerer, arg.expression)) continue;
    const pure = pureForwardedValues(lowerer, arg.expression);
    if (pure !== null) {
      for (const value of pure) if (!add(value.type)) return null;
      continue;
    }
    const tuple = fixedTupleSpreadInfo(lowerer, arg.expression);
    if (tuple !== null) {
      for (const field of tuple.fields) if (!add(field.type)) return null;
      continue;
    }
    // A runtime-length spread fills the arm slots that remain; completeArgs
    // packs it for them. After them it has no parameter to fill.
    if (slot >= named) return null;
    return tail;
  }
  return tail;
}

export function completeArgs(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  shapes: readonly ParamShape[],
  loc: SrcLoc,
  blame: ts.Node,
  /** Pre-lowered values virtually PREPENDED to the argument list — the
   * tagged-template strings object, which has no ts.Expression to lower
   * (lowerTaggedTemplate builds it). Each rides the same slot-directed
   * coercion an ordinary argument gets (coerceInto against its shape,
   * DYN conversion in a dyn rest, element coercion in a typed rest). */
  leading?: readonly IrExpr[],
  /** Collects the evaluation of effectful surplus arguments (JS evaluates
   * every argument in order and drops the ones past the declared
   * parameters). A caller that supplies a list sequences them around the
   * call it builds; a caller without one keeps the refusal below. */
  surplusPrelude?: IrStmt[],
): IrExpr[] {
  return completeArgsInto(lowerer, argNodes, shapes, loc, blame, leading, null, surplusPrelude ?? null);
}

/** A completed argument list plus the surplus evaluation it owes past its
 * last argument. `trailing` is non-empty only when the callee names no
 * parameter at all, so no argument position exists to run a surplus
 * operand's effects from: the call site runs them after the (empty) argument
 * list and before the invocation (withTrailingEffects). */
export interface CompletedCallArgs {
  args: IrExpr[];
  trailing: IrStmt[];
}

/** completeArgs for a call site that can run trailing surplus effects
 * between argument evaluation and invocation: a callee with no evaluated
 * receiver (a named function, a class constructor), so nothing is evaluated
 * between the arguments and the call itself. */
export function completeCallArgs(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  shapes: readonly ParamShape[],
  loc: SrcLoc,
  blame: ts.Node,
  leading?: readonly IrExpr[],
): CompletedCallArgs {
  const trailing: IrStmt[] = [];
  const args = completeArgsInto(lowerer, argNodes, shapes, loc, blame, leading, trailing, null);
  return { args, trailing };
}

/** `call` preceded by the surplus effects its completion carried. Only
 * sound when `call` evaluates nothing of its own before invoking, which
 * completeCallArgs' callers guarantee. */
export function withTrailingEffects(call: IrExpr, trailing: readonly IrStmt[]): IrExpr {
  if (trailing.length === 0) return call;
  return { kind: "seqExpr", stmts: [...trailing], result: call, type: call.type, loc: call.loc };
}

function completeArgsInto(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  shapes: readonly ParamShape[],
  loc: SrcLoc,
  blame: ts.Node,
  leading: readonly IrExpr[] | undefined,
  /** Where surplus effects go when no argument position can carry them;
   * null makes that case fence. */
  trailing: IrStmt[] | null,
  /** Where the evaluation of an effectful surplus source argument goes, when
   * the caller has a place to sequence it (the object-method lane needs one
   * because only the fully dynamic call lowers a surplus argument itself);
   * null keeps the refusal for the callers that have none. */
  surplusPrelude: IrStmt[] | null,
): IrExpr[] {
  return completeArgsInto(lowerer, argNodes, shapes, loc, blame, leading, null);
}

/** A completed argument list plus the surplus evaluation it owes past its
 * last argument. `trailing` is non-empty only when the callee names no
 * parameter at all, so no argument position exists to run a surplus
 * operand's effects from: the call site runs them after the (empty) argument
 * list and before the invocation (withTrailingEffects). */
export interface CompletedCallArgs {
  args: IrExpr[];
  trailing: IrStmt[];
}

/** completeArgs for a call site that can run trailing surplus effects
 * between argument evaluation and invocation: a callee with no evaluated
 * receiver (a named function, a class constructor), so nothing is evaluated
 * between the arguments and the call itself. */
export function completeCallArgs(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  shapes: readonly ParamShape[],
  loc: SrcLoc,
  blame: ts.Node,
  leading?: readonly IrExpr[],
): CompletedCallArgs {
  const trailing: IrStmt[] = [];
  const args = completeArgsInto(lowerer, argNodes, shapes, loc, blame, leading, trailing);
  return { args, trailing };
}

/** `call` preceded by the surplus effects its completion carried. Only
 * sound when `call` evaluates nothing of its own before invoking, which
 * completeCallArgs' callers guarantee. */
export function withTrailingEffects(call: IrExpr, trailing: readonly IrStmt[]): IrExpr {
  if (trailing.length === 0) return call;
  return { kind: "seqExpr", stmts: [...trailing], result: call, type: call.type, loc: call.loc };
}

function completeArgsInto(
  lowerer: Lowerer,
  argNodes: readonly ts.Expression[],
  shapes: readonly ParamShape[],
  loc: SrcLoc,
  blame: ts.Node,
  leading: readonly IrExpr[] | undefined,
  /** Where surplus effects go when no argument position can carry them;
   * null makes that case fence. */
  trailing: IrStmt[] | null,
): IrExpr[] {
  // Conversion eligibility can traverse the whole recursive parameter
  // graph. Ordinary calls and fixed tuples never need that analysis.
  const runtimeSpreads = argNodes.filter(
    (arg): arg is ts.SpreadElement =>
      ts.isSpreadElement(arg) &&
      !fixedTupleSpreadInfo(lowerer, arg.expression) &&
      !emptyTupleSpread(lowerer, arg.expression),
  );
  // Spread operands lowered while choosing the completion, each exactly once.
  const loweredSpreads = new Map<ts.Expression, IrExpr>();
  const lowerSpread = (arg: ts.SpreadElement): IrExpr =>
    loweredSpreads.get(arg) ?? lowerer.lowerExpr(arg.expression);
  // The hidden actual-argument array (ParamMode "arguments") is one of the
  // trailing slots. A signature that also declares a rest parameter packs
  // both from the same argument list, so the whole list is built as one
  // dynamic array (dynArgumentPack) even without a runtime-length spread:
  // the rest slots slice it and the hidden array is the list itself.
  const argumentsAt = shapes.findIndex((shape) => shape.mode === "arguments");
  const declaresRest = shapes.some((shape) => shape.mode === "rest" || shape.mode === "dynRest");
  if (
    (runtimeSpreads.length > 0 &&
      canCompleteRuntimeSpread(lowerer, shapes) &&
      !spreadsFillTypedRest(
        lowerer,
        shapes,
        argNodes,
        leading?.length ?? 0,
        runtimeSpreads,
        loweredSpreads,
      )) ||
    (argumentsAt >= 0 && declaresRest && canCompleteRuntimeSpread(lowerer, shapes))
  ) {
    // Runtime-length spreads determine the complete argument list before
    // any parameter default runs. Build it once in source order, then
    // extract the fixed native ABI slots; missing elements are undefined.
    const { stmts, pack: ref } = dynArgumentPack(lowerer, argNodes, loc, {
      leading,
      blame,
      lowerSpread,
    });
    const args = shapes.map((shape, index): IrExpr => {
      if (shape.mode === "arguments") return ref();
      const value: IrExpr =
        shape.mode === "rest" || shape.mode === "dynRest"
          ? {
              kind: "dynInvoke",
              recv: ref(),
              method: "slice",
              calleeName: "arguments.slice",
              args: [
                {
                  kind: "dynFrom",
                  value: { kind: "numLit", value: index, type: F64, loc },
                  type: DYN,
                  loc,
                },
              ],
              type: DYN,
              loc,
            }
          : {
              kind: "dynKeyGet",
              value: ref(),
              key: { kind: "strLit", value: String(index), type: STRING, loc },
              type: DYN,
              loc,
            };
      return lowerer.coerceInto(blame, value, shape.type);
    });
    // Every supported form has at least one native slot to carry the
    // evaluation prefix, including calls whose only slot is their rest.
    args[0] = { kind: "seqExpr", stmts, result: args[0]!, type: args[0]!.type, loc };
    return args;
  }
  /** One argument position: a source node still to lower, or a value lowered
   * ahead of the completion. `owes` names the evaluation a pre-lowered entry
   * carries rather than having performed: a fixed tuple spread's fields read a
   * hidden tuple local that the spread's operand initializes, so the entry's
   * IR starts with that initialization. Entries already evaluated where they
   * stood (leading values, forwarded slots) leave it unset. A call that cannot
   * pass an entry must not assume the entry is effect-free: only `owes`'s own
   * lowering says whether dropping it drops an observable effect. */
  type ArgSource =
    | ts.Expression
    | { ir: IrExpr; node?: ts.Expression | undefined; owes?: IrExpr | undefined };
  const isIr = (s: ArgSource | undefined): s is { ir: IrExpr; owes?: IrExpr | undefined } =>
    s !== undefined && !(s instanceof AstNode);
  const sources: ArgSource[] = leading?.map((ir) => ({ ir })) ?? [];
  for (const arg of argNodes) {
    if (!ts.isSpreadElement(arg)) {
      sources.push(arg);
      continue;
    }
    if (emptyTupleSpread(lowerer, arg.expression)) continue;
    const pure = pureForwardedValues(lowerer, arg.expression);
    if (pure) {
      for (const value of pure) sources.push({ ir: value });
      continue;
    }
    const tuple = fixedTupleSpreadInfo(lowerer, arg.expression);
    if (!tuple) {
      sources.push(arg);
      continue;
    }
    // A fixed tuple has a compile-time argument count, so flatten it into
    // the callee's ordinary positional ABI. The operand itself still
    // evaluates exactly once and at the spread's source-order position:
    // the first extracted field carries a seqExpr that initializes one
    // hidden tuple local, and every later field reads that same local.
    // Tuple fields are owned reads, so the call receives the same +1
    // values as separately written arguments while the saved tuple stays
    // alive through the call.
    const spreadLoc = locOf(arg);
    // A forwarded tuple seen through type assertions (`...(arguments as
    // unknown as Parameters<F>)`) spreads the tuple itself.
    const operand =
      forwardedTupleType(lowerer, arg.expression) !== null
        ? withoutParenthesesTypeWrappers(arg.expression)
        : arg.expression;
    const value = lowerer.coerceInto(arg.expression, lowerer.lowerExpr(operand), tuple.type);
    const saved = lowerer.declareHiddenLocal("%callSpread", tuple.type);
    const savedRef = (): IrExpr => ({
      kind: "varRef",
      localId: saved.id,
      type: tuple.type,
      loc: spreadLoc,
    });
    const literal = ts.isArrayLiteralExpression(withoutParenthesesTypeWrappers(arg.expression))
      ? (withoutParenthesesTypeWrappers(arg.expression) as ts.ArrayLiteralExpression)
      : undefined;
    tuple.fields.forEach((field, i) => {
      const read: IrExpr = {
        kind: "recordGet",
        obj: savedRef(),
        shapeId: tuple.type.shapeId,
        field: field.name,
        type: field.type,
        loc: spreadLoc,
      };
      sources.push({
        node: literal?.elements.nodes[i] as ts.Expression | undefined,
        // Only the first field's IR initializes the tuple the others read;
        // every later field is a plain read of it.
        owes: i === 0 ? value : undefined,
        ir:
          i === 0
            ? {
                kind: "seqExpr",
                stmts: [{ kind: "varDecl", localId: saved.id, init: value, loc: spreadLoc }],
                result: read,
                type: field.type,
                loc: spreadLoc,
              }
            : read,
      });
    });
  }
  const restAt = shapes.findIndex(
    (s) => s.mode === "rest" || s.mode === "dynRest" || s.mode === "arguments",
  );
  const positional = restAt >= 0 ? shapes.slice(0, restAt) : [...shapes];
  // tsc rejects a TypeScript call that supplies more arguments than the
  // callee's parameter list, so reaching this with a surplus argument means
  // the shapes are narrower than the signature the call was checked
  // against: an override whose extra trailing optional/defaulted parameters
  // live only on its own body, while the inherited slot (and any virtual
  // dispatch through it) carries the base arity alone. Refuse rather than
  // drop the surplus values and their side effects. JavaScript sources are
  // arity-permissive and keep filling what fits.
  if (
    restAt < 0 &&
    sources.length > shapes.length &&
    !isJsSourceFile(ts.getSourceFileOfNode(blame))
  )
    lowerer.unsupported(
      "SC1090",
      blame,
      "a call supplying more arguments than the native parameter list " +
        "(an override that declares parameters past the inherited slot arity " +
        "can only be called on its own type, where the call goes straight to " +
        "its body — behind a virtual slot, only the inherited arity travels)",
    );
  if (restAt >= 0 && shapes[restAt]!.mode === "arguments") {
    // JS `arguments` contains every supplied value, including fixed
    // parameters. Store each call expression once, in source order, so
    // both the native parameter slots and the full array read it.
    const stmts: IrStmt[] = [];
    const passed: IrExpr[] = sources.map((source, i) => {
      if (!isIr(source) && ts.isSpreadElement(source)) {
        lowerer.unsupported(
          "SC1090",
          source,
          "spread arguments into fixed parameter positions (a spread can only fill a rest parameter)",
        );
      }
      const slotType = i < restAt ? positional[i]!.type : DYN;
      let value: IrExpr;
      if (isIr(source)) {
        let ir = source.ir;
        // Tuple-spread storage also feeds later arguments. Declare it in
        // this shared sequence, not inside one argument's initializer,
        // whose statement frame ends before the next field is read.
        if (ir.kind === "seqExpr") {
          stmts.push(...ir.stmts);
          ir = ir.result;
        }
        value = lowerer.coerceInto(source.node ?? blame, ir, slotType);
      } else value = lowerer.lowerExprExpecting(source, slotType);
      const saved = lowerer.declareHiddenLocal("%callArg", slotType);
      stmts.push({ kind: "varDecl", localId: saved.id, init: value, loc: value.loc });
      return { kind: "varRef", localId: saved.id, type: slotType, loc: value.loc };
    });
    const fixed = positional.map((shape, i): IrExpr => {
      if (i < passed.length) return passed[i]!;
      if (shape.mode === "omittable" || lowerer.bareUndefinedArmedUnion(shape.type))
        return shape.callDefault ?? lowerer.undefinedArgFor(shape.type, loc, blame);
      if (shape.type.kind === "dyn") return dynUndefinedExpr(loc);
      lowerer.unsupported("SC1090", blame, "this call form");
    });
    const elems = passed.map((value) => lowerer.coerceInto(blame, value, DYN));
    const full: IrExpr = { kind: "dynArrLit", elems, type: DYN, loc };
    const out = [...fixed, full];
    if (stmts.length > 0) {
      out[0] = { kind: "seqExpr", stmts, result: out[0]!, type: out[0]!.type, loc };
    }
    return out;
  }
  const out: IrExpr[] = positional.map((shape, i) => {
    const src = sources[i];
    if (isIr(src)) return lowerer.coerceInto(src.node ?? blame, src.ir, shape.type);
    const arg = src;
    if (arg && ts.isSpreadElement(arg)) {
      // A spread landing on FIXED parameter positions would need the
      // array's length to decide arity at runtime — the compile-time
      // completion has no home for that. Spreads fill REST slots only.
      lowerer.unsupported(
        "SC1090",
        arg,
        "spread arguments into fixed parameter positions (a spread can only fill a rest parameter)",
      );
    }
    if (arg) {
      let operand = arg;
      while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
      if (ts.isVoidExpression(operand)) {
        const absent = omittedArgFor(lowerer, shape.type, loc);
        const effect = lowerStaticallyUndefinedArgument(lowerer, operand);
        if (absent && effect) return defaultAfterUndefined(effect, absent);
      }
      if (shape.type.kind === "f64") {
        // A number parameter is a ToNumber sink in Node: a value the checker
        // types number but whose runtime value may still be undefined — a
        // non-null asserted dictionary read widened into an undefined-bearing
        // union — computes NaN, as `undefined + n` does, instead of trapping
        // at the parameter slot. 0.5.1 and pre-#4946 builds behaved this way.
        // The argument lowers EXACTLY ONCE: the ToNumber treatment is decided
        // from the lowered value's type, never by re-lowering through
        // lowerExprExpecting (a second pass would duplicate side effects and
        // hidden locals, doubling the work of nested numeric calls level by
        // level).
        const value = lowerer.lowerExprBeforeSlotCoercion(arg, shape.type);
        const converted = lowerScalarUnionNumber(lowerer, value, arg, loc);
        return converted ?? lowerer.coerceExistingInto(arg, value, shape.type);
      }
      return lowerer.lowerExprExpecting(arg, shape.type);
    }
    if (shape.mode !== "omittable" && !lowerer.bareUndefinedArmedUnion(shape.type)) {
      // A missing argument for a CHECKED-DYNAMIC param (an implicit-any
      // JS signature called short — `mustCall(fn)` with `expected`
      // omitted): JS fills undefined, and the dyn slot holds exactly
      // that — the undefined dyn value. tsc's arity families don't gate
      // .js builds (SEMANTICS.md 116), so the completion lands here.
      if (shape.type.kind === "dyn") {
        return dynUndefinedExpr(loc);
      }
      // tsc's arity checking admits omitting only the omittable suffix;
      // reaching here means a call form we don't model — defensive.
      lowerer.unsupported("SC1090", blame, "this call form");
    }
    if (shape.callDefault) return shape.callDefault;
    return lowerer.undefinedArgFor(shape.type, loc, blame);
  });
  if (restAt >= 0 && shapes[restAt]!.mode === "dynRest") {
    // The VARIADIC dyn pack (a JS `...args` with no static element
    // type, or the synthetic `arguments` slot): surplus arguments
    // convert through the dyn boundary into one fresh dyn array —
    // exactly what the boxed call thunk builds for indirect calls.
    const elems = sources.slice(restAt).map((a): IrExpr => {
      if (isIr(a)) return lowerer.coerceInto(a.node ?? blame, a.ir, DYN);
      if (ts.isSpreadElement(a)) {
        lowerer.unsupported("SC1090", a, "spread arguments into a dynamic rest parameter");
      }
      return lowerer.lowerExprExpecting(a, DYN);
    });
    out.push({ kind: "dynArrLit", elems, type: DYN, loc });
  } else if (restAt >= 0) {
    const restType = shapes[restAt]!.type;
    // A TUPLE-typed rest (`(...[x, y]: [number, number])` — the pattern
    // rest form): tsc pins the call to exactly the tuple's arity, so
    // the pack is a positional record literal. Spreads stay fenced —
    // their length is a runtime fact the fixed shape cannot take.
    if (restType.kind === "record") {
      const tupleShape = lowerer.shapes.get(restType.shapeId);
      if (tupleShape?.tuple) {
        const rest = sources.slice(restAt);
        if (
          rest.some((a) => !isIr(a) && ts.isSpreadElement(a)) ||
          rest.length !== tupleShape.fields.length
        ) {
          lowerer.unsupported(
            "SC1090",
            blame,
            "spread or arity-mismatched arguments into a tuple-typed rest parameter",
          );
        }
        out.push({
          kind: "recordLit",
          fields: rest.map((a, i) => {
            const f = tupleShape.fields.find((x) => x.name === String(i))!;
            return {
              name: f.name,
              value: isIr(a)
                ? lowerer.coerceInto(a.node ?? blame, a.ir, f.type)
                : lowerer.lowerExprExpecting(a, f.type),
            };
          }),
          type: restType,
          loc,
        });
        return out;
      }
    }
    if (restType.kind !== "array") lowerer.unsupported("SC1090", blame, "this call form");
    // A `(T | undefined)[]` rest (stored as T elements) packs undefined
    // arguments as present undefined elements.
    const restNodes = sources.slice(restAt);
    // Plain arguments and spreads, also together with spread tuple fields
    // (pre-lowered): each item, in argument order.
    if (
      restType.optionalElements === true &&
      (!restNodes.some(isIr) || restNodes.some((a) => !isIr(a) && ts.isSpreadElement(a)))
    ) {
      const items: (ts.Expression | IrExpr)[] = [];
      for (const a of restNodes) {
        if (isIr(a)) items.push(a.ir);
        else items.push(a);
      }
      out.push(lowerArraySpreadItems(lowerer, items, restType.elem, restType, loc));
      return out;
    }
    // Tuple-spread values (pre-lowered) and plain arguments pack the same
    // way. Each value evaluates once, in argument order.
    if (
      restType.optionalElements === true &&
      !restNodes.some((a) => !isIr(a) && ts.isSpreadElement(a))
    ) {
      const stmts: IrStmt[] = [];
      const values = restNodes.map((a): IrExpr => {
        // A tuple field is read where its spread appears: a later
        // argument may write the tuple.
        let value: IrExpr;
        if (isIr(a)) {
          value = a.ir;
          if (value.kind === "seqExpr") {
            stmts.push(...value.stmts);
            value = value.result;
          }
        } else value = lowerer.lowerExpr(a as ts.Expression);
        const saved = lowerer.declareHiddenLocal("%callArg", value.type);
        stmts.push({ kind: "varDecl", localId: saved.id, init: value, loc: value.loc });
        return { kind: "varRef", localId: saved.id, type: value.type, loc: value.loc };
      });
      const items = lowerArrayValueItems(lowerer, values, restType.elem, restType, loc);
      out.push(
        stmts.length === 0 ? items : { kind: "seqExpr", stmts, result: items, type: restType, loc },
      );
      return out;
    }
    // The rest pack is a fresh array per call; surplus SPREADS copy
    // their elements in (JS-exact — `f(a, ...xs, b, ...ys)` packs in
    // order, sources untouched).
    const spreads: number[] = [];
    const elems = sources.slice(restAt).map((a, i) => {
      if (isIr(a)) return lowerer.coerceInto(a.node ?? blame, a.ir, restType.elem);
      if (ts.isSpreadElement(a)) {
        let src = lowerSpread(a);
        // A `T[]` into a `(T | undefined)[]` rest: read every element as JS
        // does, holes and present undefined as undefined.
        const lift = holeReadingLift(lowerer, src.type, restType, loc);
        if (lift) src = { kind: "call", callee: lift, args: [src], type: restType, loc: src.loc };
        // A same-element Set spread drains first (setIntrinsic toArray).
        if (src.type.kind === "set" && typeEquals(src.type.elem, restType.elem)) {
          src = {
            kind: "setIntrinsic",
            method: "toArray",
            receiver: src,
            args: [],
            type: arrayOf(src.type.elem),
            loc: locOf(a),
          };
        }
        // A CLASS ITERABLE spread (`foo(...new SymbolIterator)`) drains
        // through its protocol into a fresh array (classIteratorDrainCall).
        if (src.type.kind === "object") {
          const drained = lowerer.classIteratorDrainCall(src, locOf(a), restType.elem);
          if (drained) src = drained;
        }
        // Same-family arrays whose element lifts reshape through the
        // interned width helper (the array-literal spread rule).
        if (src.type.kind === "array" && !typeEquals(src.type, restType)) {
          const w = lowerer.widthCoerce(src, restType);
          if (w) src = w;
        }
        if (!typeEquals(src.type, restType)) {
          lowerer.unsupported(
            "SC1090",
            a,
            `spreading '${lowerer.fmt(src.type)}' into a '${lowerer.fmt(restType)}' rest parameter (only a same-element-type array spreads)`,
          );
        }
        spreads.push(i);
        return src;
      }
      return lowerer.lowerExprExpecting(a, restType.elem);
    });
    out.push({
      kind: "arrayLit",
      elems,
      ...(spreads.length > 0 ? { spreads } : {}),
      type: restType,
      loc,
    });
  } else {
    // Surplus args without a rest param: JS evaluates them in order and
    // DROPS them (tsc's arity families don't gate .js builds —
    // SEMANTICS.md 116, so `f(a, b, c, d)` against `function f(a, b, c)`
    // reaches here). The completed call has no slot for them — pushing
    // them through would break the one-signature contract (the validator
    // catches exactly that). Effect-free lowerings (literals, plain
    // reads, closures — the recordLit drop-field list) drop at compile
    // time, JS-exact. Everything else still runs: a pre-lowered entry that
    // carries its own evaluation (a fixed tuple spread's field, whose first
    // value initializes the tuple the fields read) is evaluated after the
    // last parameter and discarded, and an EFFECTFUL source argument (a
    // call, an await, an assignment) has no evaluation slot in an
    // expression-position completion, so it fences by name rather than
    // being skipped without a diagnostic.
    const effects: IrStmt[] = [];
    for (let i = positional.length; i < sources.length; i++) {
      const a = sources[i]!;
      if (isIr(a)) {
        // A pre-lowered entry is already evaluated, or owes an evaluation that
        // is itself unobservable (a forwarded slot, a tuple the spread reads
        // from a name): nothing of its own is left to run.
        if (a.owes === undefined || isSafeToDiscard(a.owes)) continue;
        effects.push(...discardedStatements(a.ir));
        continue;
      }
      if (ts.isSpreadElement(a)) {
        lowerer.unsupported(
          "SC1090",
          a,
          "spread arguments into fixed parameter positions (a spread can only fill a rest parameter)",
        );
      }
      const v = lowerer.lowerExpr(a);
      if (isSafeToDiscard(v)) continue;
      if (surplusPrelude === null) {
        lowerer.unsupported(
          "SC1090",
          a,
          "surplus arguments with side effects (JS evaluates surplus arguments to a function without a rest parameter, then drops them; only effect-free surplus arguments compile)",
        );
      }
      surplusPrelude.push({ kind: "exprStmt", expr: v, loc: v.loc });
    }
    if (effects.length > 0) runSurplusEffects(lowerer, out, effects, blame, trailing);
  }
  return out;
}

/** Whether `value` is built only from literals, so evaluating it later yields
 * the same value: no read of a variable, field or element that an
 * intervening effect could write. */
function isLiteralTree(value: IrExpr): boolean {
  switch (value.kind) {
    case "numLit":
    case "strLit":
    case "boolLit":
    case "unitLit":
    case "fieldAbsent":
      return true;
    case "unary":
    case "toBool":
      return isLiteralTree(value.operand);
    case "bin":
    case "strConcat":
      return isLiteralTree(value.left) && isLiteralTree(value.right);
    case "unionWrap":
    case "dynFrom":
      return isLiteralTree(value.value);
    default:
      return false;
  }
}

/** The statements that evaluate `value` and discard it: the statement frame a
 * pre-lowered entry carries, then the value itself where reading it is
 * observable. */
function discardedStatements(value: IrExpr): IrStmt[] {
  if (value.kind !== "seqExpr") return [{ kind: "exprStmt", expr: value, loc: value.loc }];
  const stmts = [...value.stmts];
  if (!isSafeToDiscard(value.result))
    stmts.push({ kind: "exprStmt", expr: value.result, loc: value.result.loc });
  return stmts;
}

/** Runs surplus `effects` where a completed call has no slot for them: after
 * the last argument evaluates and before the call. The ABI has no slot past the
 * parameters it names, so a surplus value the call cannot pass runs from the
 * last argument's own position. The last argument's value is the one JS read
 * BEFORE the surplus ran: `one(x, ...set())` passes x's old value even when
 * set() writes x, so a value that discarding would not observe may still change
 * under the effects. It is snapshotted into a hidden local ahead of them; only
 * a literal tree, whose value nothing can change, moves behind them (as does a
 * read of a unit-typed slot, which holds its one value whatever runs). A
 * callee with no parameter at all has no position: the effects go to
 * `trailing` for a call site that runs them before invoking, or fence. */
function runSurplusEffects(
  lowerer: Lowerer,
  out: IrExpr[],
  effects: readonly IrStmt[],
  blame: ts.Node,
  trailing: IrStmt[] | null,
): void {
  const at = out.length - 1;
  const last = out[at];
  if (last === undefined) {
    if (trailing) {
      trailing.push(...effects);
      return;
    }
    // The callee names no parameter at all, and this call site evaluates
    // something between its arguments and the call (a receiver, a callee
    // value), so the completed call has no position to run them from.
    lowerer.unsupported(
      "SC1090",
      blame,
      "surplus arguments with side effects (JS evaluates surplus arguments to a function without a rest parameter, then drops them; only effect-free surplus arguments compile)",
    );
  }
  const stmts: IrStmt[] = [];
  let value = last;
  if (value.kind === "seqExpr") {
    stmts.push(...value.stmts);
    value = value.result;
  }
  if (isLiteralTree(value) || (isUnitType(value.type) && isSafeToDiscard(value))) {
    out[at] = {
      kind: "seqExpr",
      stmts: [...stmts, ...effects],
      result: value,
      type: value.type,
      loc: last.loc,
    };
    return;
  }
  if (value.type.kind === "void" || isUnitType(value.type)) {
    // No storage to hold a valueless slot's value while the surplus runs.
    lowerer.unsupported(
      "SC1090",
      blame,
      "surplus arguments with side effects on a call whose last parameter is void or unit-typed",
    );
  }
  const staged = lowerer.declareHiddenLocal("%callArg", value.type);
  stmts.push({ kind: "varDecl", localId: staged.id, init: value, loc: value.loc }, ...effects);
  out[at] = {
    kind: "seqExpr",
    stmts,
    result: { kind: "varRef", localId: staged.id, type: value.type, loc: value.loc },
    type: value.type,
    loc: last.loc,
  };
}

/** The undefined arm of an undefined-armed union `type`, wrapped (a
 * unitLit under a unionWrap) — the value every "absent" slot holds: an
 * omitted optional argument, an omitted optional record field. Null when
 * `type` has no undefined arm to wrap into. */
export function wrappedUndefined(lowerer: Lowerer, type: IrType, loc: SrcLoc): IrExpr | null {
  const unit: IrExpr = { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  const wrapped = lowerer.coerceToExpected(unit, type);
  return wrapped.kind === "unionWrap" ? wrapped : null;
}

/** The synthesized argument for an omitted omittable param: the interned
 * undefined arm of the param's `T | undefined` ABI union, or the checked-dynamic tree
 * undefined for a checked-dynamic param (`bar?: any`). */

export function omittedArgFor(lowerer: Lowerer, type: IrType, loc: SrcLoc): IrExpr | null {
  if (type.kind === "dyn") return dynUndefinedExpr(loc);

  return lowerer.wrappedUndefined(type, loc);
}

/** Complete a call through a value whose type is a checked-dynamic
 * variadic (`rest` with no ABI spelling): the declared parameters, then
 * the single synthetic trailing dyn array the value's lifted signature
 * hides — the same slot the boxed call thunk fills. Callers hold the
 * slot's ABI open in `callValue` (the last argument carries no declared
 * parameter). Null when an omitted parameter has no absent spelling: the
 * boxed lane keeps JavaScript's arity for that shape. */
export function checkedRestCallArgs(
  lowerer: Lowerer,
  call: ts.CallExpression,
  funcType: IrType & { kind: "func" },
  loc: SrcLoc,
): IrExpr[] | null {
  const declared = funcType.params;
  const nodes = call.arguments.nodes;
  // `arguments` holds every actual argument, so an argument the caller
  // passed for a declared parameter is also one of its entries. Node passes
  // the argument once: the parameter and the entry read the same value, and
  // its side effects run once. Lower it once into a hidden local and pass
  // the local to both slots.
  const shared = funcType.argumentsAll === true;
  if (shared) {
    for (let i = 0; i < declared.length && i < nodes.length; i++) {
      const type = declared[i]!;
      if (type.kind !== "void" && !lowerer.dynConvertible(type)) return null;
    }
  }
  const args: IrExpr[] = [];
  const values: IrExpr[] = [];
  for (let i = 0; i < declared.length; i++) {
    const node = nodes[i];
    if (!node) {
      const absent = omittedArgFor(lowerer, declared[i]!, loc);
      if (!absent) return null;
      args.push(absent);
      continue;
    }
    const value = lowerer.lowerExprExpecting(node, declared[i]);
    if (!shared) {
      args.push(value);
      continue;
    }
    const local = lowerer.declareHiddenLocal("%argument", value.type);
    const ref = varRef(local.id, local.type, loc);
    args.push({
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
      result: ref,
      type: local.type,
      loc,
    });
    values.push(ref);
  }
  // `arguments` holds every actual argument; a rest parameter only the
  // ones the declared parameters do not cover.
  let tail: IrExpr[];
  if (shared) {
    tail = [];
    for (let i = 0; i < nodes.length; i++) {
      const value = values[i];
      const boxed = value ? lowerer.coerceToExpected(value, DYN) : null;
      if (boxed && !typeEquals(boxed.type, DYN)) return null;
      tail.push(boxed ?? lowerer.lowerExprExpecting(nodes[i]!, DYN));
    }
  } else {
    tail = nodes.slice(declared.length).map((arg) => lowerer.lowerExprExpecting(arg, DYN));
  }
  args.push({ kind: "dynArrLit", elems: tail, type: DYN, loc });
  return args;
}

/** Complete an indirect static call against its func value ABI. Ordinary
 * fixed-width values retain the historical optional-suffix completion.
 * Typed-rest values reinterpret their final array slot as a rest ParamShape
 * and reuse completeArgs, including fixed-tuple and same-element array
 * spreads with source-order/evaluate-once semantics. */
export function completeFuncValueArgs(
  lowerer: Lowerer,
  call: ts.CallExpression,
  funcType: IrType & { kind: "func" },
  loc: SrcLoc,
): IrExpr[] {
  if (funcType.rest === true && funcType.restAbi === "typed") {
    const rest = funcType.params[funcType.params.length - 1];
    if (!rest || rest.kind !== "array") {
      throw new InternalCompilerError("typed-rest function value has no trailing array ABI slot");
    }
    const shapes: ParamShape[] = funcType.params.slice(0, -1).map((type) => ({
      type,
      mode: omittedArgFor(lowerer, type, loc) ? "omittable" : "required",
    }));
    shapes.push({ type: rest, mode: "rest" });
    // The value receives the arguments its caller actually passed as a
    // hidden trailing array (argumentsAll): the rest array only holds the
    // ones the named parameters do not cover.
    if (funcType.argumentsAll === true) shapes.push({ type: DYN, mode: "arguments" });
    return completeArgs(lowerer, call.arguments.nodes, shapes, loc, call);
  }
  // A fixed-tuple spread (`fn(...args)` over a tuple-typed rest binding)
  // has a compile-time arity: completion flattens it into the positional
  // slots exactly like a direct call's.
  if (
    funcType.rest !== true &&
    call.arguments.nodes.some(ts.isSpreadElement) &&
    call.arguments.nodes.every(
      (arg) =>
        !ts.isSpreadElement(arg) ||
        fixedTupleSpreadInfo(lowerer, arg.expression) !== null ||
        emptyTupleSpread(lowerer, arg.expression),
    )
  ) {
    const shapes: ParamShape[] = funcType.params.map((type) => ({
      type,
      mode: omittedArgFor(lowerer, type, loc) ? "omittable" : "required",
    }));
    // The value reads the arguments its caller actually passed from its
    // hidden trailing array (argumentsAll), so the slot must be filled.
    if (funcType.argumentsAll === true) shapes.push({ type: DYN, mode: "arguments" });
    return completeArgs(lowerer, call.arguments.nodes, shapes, loc, call);
  }
  // A value whose signature can take a different number of arguments than
  // it names (an optional, defaulted or rest parameter) reads the actual
  // argument list from its hidden trailing array (argumentsAll). For a dyn
  // rest that same array is the rest slot, so it carries every supplied
  // value and is completed once, in source order.
  if (funcType.argumentsAll === true) {
    const shapes: ParamShape[] = funcType.params.map((type) => ({
      type,
      mode: omittedArgFor(lowerer, type, loc) ? "omittable" : "required",
    }));
    shapes.push({ type: DYN, mode: "arguments" });
    return completeArgs(lowerer, call.arguments.nodes, shapes, loc, call);
  }
  const args = call.arguments.nodes.map((arg, index) =>
    lowerer.lowerExprExpecting(arg, funcType.params[index]),
  );
  // Effect-free surplus arguments of a fixed-arity value (`(r: void) =>
  // void` drops its void slot) evaluate to nothing observable: drop them,
  // as the callee ignores them.
  while (
    funcType.rest !== true &&
    args.length > funcType.params.length &&
    isSafeToDiscard(args[args.length - 1]!)
  ) {
    args.pop();
  }
  for (let i = args.length; i < funcType.params.length; i++) {
    const absent = omittedArgFor(lowerer, funcType.params[i]!, loc);
    if (!absent) {
      lowerer.unsupported(
        "SC1090",
        call,
        "calls omitting a non-optional parameter of the callee's type",
      );
    }
    args.push(absent);
  }
  return args;
}

export function undefinedArgFor(
  lowerer: Lowerer,
  type: IrType,
  loc: SrcLoc,
  blame: ts.Node,
): IrExpr {
  if (type.kind === "dyn") return dynUndefinedExpr(loc);

  const wrapped = lowerer.wrappedUndefined(type, loc);
  if (!wrapped) {
    // Omittable params always carry an undefined-armed union (paramShape
    // guarantees it) — defensive.
    lowerer.unsupported("SC1090", blame, "this call form");
  }
  return wrapped;
}

export function lowerSpreadArgsCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  callee: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  // TypeScript reaches this lane for checked-dynamic variadic callees
  // (`(...args: unknown[]) => R`) and for checked-dynamic method values
  // (a dyn array's `push`/`concat`), each of whose ABI is the JS one.
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    callee.type.kind !== "dyn" &&
    !(callee.type.kind === "func" && callee.type.rest === true && callee.type.restAbi === undefined)
  )
    return null;
  if (!expr.arguments.nodes.some((a) => ts.isSpreadElement(a))) return null;
  if (callee.type.kind !== "dyn" && callee.type.kind !== "func") return null;
  const calleeName =
    ts.isPropertyAccessExpression(expr.expression) || ts.isElementAccessExpression(expr.expression)
      ? ts.getTextOfNode(expr.expression)
      : ts.isIdentifier(expr.expression)
        ? expr.expression.text
        : "value";
  // Lower every argument ONCE, in source order (the IR nests them in
  // exactly this order, so runtime evaluation order is JS's).
  const parts = expr.arguments.nodes.map((a) =>
    ts.isSpreadElement(a)
      ? { spreadOf: a.expression, node: null, v: lowerer.lowerExpr(a.expression) }
      : { spreadOf: null, node: a as ts.Expression, v: lowerer.lowerExpr(a) },
  );
  const spreadParts = parts.filter((p) => p.spreadOf !== null);
  const getR = (id: string) => lowerer.shapes.get(id);
  const getU = (id: string) => lowerer.unions.get(id);
  const anyJsvalSpread = spreadParts.some((_p) => false);
  if (
    !anyJsvalSpread &&
    (callee.type.kind === "dyn" ||
      (callee.type.kind === "func" && canBoxFuncIntoDyn(callee.type, getR, getU))) &&
    spreadParts.every((p) => p.v.type.kind === "dyn" || canConvertToDyn(p.v.type, getR, getU))
  ) {
    const args: IrExpr[] = [];
    const spreads: { arg: number; what: string }[] = [];
    for (const p of parts) {
      if (p.spreadOf !== null) {
        // The spelling rides along for V8's nullish spread-call
        // TypeError ("v is not iterable (cannot read property ...)").
        spreads.push({ arg: args.length, what: ts.getTextOfNode(p.spreadOf) });
        args.push(checkedIterableSpread(lowerer, p.v, ts.getTextOfNode(p.spreadOf), loc));
      } else {
        args.push(lowerer.coerceInto(p.node!, p.v, DYN));
      }
    }
    const boxed =
      callee.type.kind === "dyn" ? callee : lowerer.coerceInto(expr.expression, callee, DYN);
    return { kind: "dynCall", callee: boxed, calleeName, args, spreads, type: DYN, loc };
  }
  // No native spread-call form fits. Arguments are already lowered, so
  // falling back to the historical
  // per-site fences would lower them a second time (duplicate lambda
  // lifts, duplicated diagnostics).
  lowerer.unsupported("SC1090", expr, "spread arguments");
}

/** True when a spread argument lands where the compile-time completion
 * cannot take it — a FIXED parameter position, or a dynamic rest slot
 * (dynRest, whose packs are built per-argument): the shapes
 * the runtime-arity lane (lowerSpreadArgsCall) serves. Typed `rest`
 * slots keep completeArgs' same-element spread packing. */
export function spreadNeedsRuntimeArity(
  lowerer: Lowerer,
  shapes: readonly ParamShape[],
  argNodes: readonly ts.Expression[],
): boolean {
  const restAt = shapes.findIndex((s) => s.mode === "rest" || s.mode === "dynRest");
  let position = 0;
  for (const arg of argNodes) {
    if (ts.isSpreadElement(arg)) {
      const tuple = fixedTupleSpreadInfo(lowerer, arg.expression);
      if (tuple) {
        position += tuple.fields.length;
        continue;
      }
      if (restAt < 0 || position < restAt || shapes[restAt]!.mode !== "rest") {
        return !canCompleteRuntimeSpread(lowerer, shapes);
      }
    }
    position++;
  }
  return false;
}

/** True when every runtime-length spread only fills a typed rest with its
 * own array type, or a `T[]` into an argument-widened `(T | undefined)[]`
 * rest. The static completion then builds one fresh rest array and converts
 * no argument to a checked-dynamic value: boxing an instance would give its
 * class (and, through the generated property helpers, the classes it
 * references) a hidden property bag. Lowers the spread operands it checks
 * into `lowered`, so each is lowered exactly once. */
function spreadsFillTypedRest(
  lowerer: Lowerer,
  shapes: readonly ParamShape[],
  argNodes: readonly ts.Expression[],
  leading: number,
  runtimeSpreads: readonly ts.SpreadElement[],
  lowered: Map<ts.Expression, IrExpr>,
): boolean {
  const restAt = typedRestAfterSpreads(lowerer, shapes, argNodes, leading);
  const restType = restAt >= 0 ? shapes[restAt]!.type : null;
  if (restType?.kind !== "array") return false;
  for (const arg of runtimeSpreads) lowered.set(arg, lowerer.lowerExpr(arg.expression));
  return runtimeSpreads.every((arg) => {
    const type = lowered.get(arg)!.type;
    return typeEquals(type, restType) || canReadHolesInto(lowerer, type, restType);
  });
}

/** The index of the typed `rest` parameter when every runtime-length spread
 * lands in it (after the fixed positions), else -1. */
function typedRestAfterSpreads(
  lowerer: Lowerer,
  shapes: readonly ParamShape[],
  argNodes: readonly ts.Expression[],
  leading: number,
): number {
  const restAt = shapes.findIndex((s) => s.mode !== "required" && s.mode !== "omittable");
  if (restAt < 0 || shapes[restAt]!.mode !== "rest") return -1;
  let position = leading;
  for (const arg of argNodes) {
    if (ts.isSpreadElement(arg)) {
      const tuple = fixedTupleSpreadInfo(lowerer, arg.expression);
      if (tuple) {
        position += tuple.fields.length;
        continue;
      }
      if (position < restAt) return -1;
    }
    position++;
  }
  return restAt;
}

/** A `T[]` spread into a `(T | undefined)[]` rest, `T | undefined` being
 * exactly what a JS read of a `T[]` element yields. */
function canReadHolesInto(lowerer: Lowerer, from: IrType, to: IrType): boolean {
  if (from.kind !== "array" || to.kind !== "array" || typeEquals(from, to)) return false;
  const elem = from.elem;
  if (elem.kind === "dyn") return false;
  return typeEquals(arrayValueType(lowerer, elem), to.elem);
}

/** The interned `%arr.holes.<n>` copy for canReadHolesInto pairs: spread
 * iteration reads holes and present undefined as undefined. Null for any
 * other pair. */
function holeReadingLift(lowerer: Lowerer, from: IrType, to: IrType, loc: SrcLoc): string | null {
  if (from.kind !== "array" || !canReadHolesInto(lowerer, from, to)) return null;
  const elem = from.elem;
  const key = `arr.holes:${typeKey(elem)}`;
  const existing = lowerer.valueHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%arr.holes", key);
  lowerer.valueHelpers.set(key, name);
  lowerer.liftedFns.push(
    buildArrayConversion(
      name,
      from,
      { kind: "arrayLit", elems: [], type: to, loc },
      (element, index, result) => ({
        kind: "arrIntrinsic",
        method: "push",
        receiver: result,
        args: [arrayValueRead(lowerer, sourceArray(element), index, elem, loc)],
        type: F64,
        loc,
      }),
      loc,
    ),
  );
  return name;
}

/** The array a buildArrayConversion element read indexes. */
function sourceArray(element: IrExpr): IrExpr {
  if (element.kind !== "arrayGet")
    throw new InternalCompilerError("array conversion element is not an array read");
  return element.arr;
}

function canCompleteRuntimeSpread(lowerer: Lowerer, shapes: readonly ParamShape[]): boolean {
  return (
    shapes.length > 0 &&
    shapes.every(
      (shape) =>
        shape.callDefault === undefined &&
        canDynCheckTo(
          shape.type,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        ),
    )
  );
}
