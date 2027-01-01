import { boolLit, dynUndefinedExpr, numLit, varRef } from "../../../ir/build.js";
import * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";
import {
  BOOL,
  CAUGHT,
  DYN,
  F64,
  STRING,
  VOID,
  arrayOf,
  type IrExpr,
  type IrParam,
  type IrStmt,
  type IrType,
  type SrcLoc,
  isUnitType,
} from "../../../ir/ir.js";
import { locOf } from "../../program.js";
import { arrayValueRead, arrayValueStore, arrayValueType } from "../array-values.js";
import { newFnCtx } from "../function-context.js";
import { lowerArrayCallback } from "./callback-arguments.js";
import { extractIteratorValue, resultRecordOf, type GenType } from "../lower-generators.js";
import {
  maybePromiseAwaitValue,
  maybePromiseSettledType,
  promiseArmedUnionOf,
  type MaybePromiseUnion,
} from "../maybe-promise.js";

/** `Array.fromAsync(source, mapFn?, thisArg?)` over an array, a string, a
 * Set or an async generator, as an async helper with the spec's loop:
 *
 *   const out = []; let k = 0;
 *   for await (const v of source) out.push(mapFn ? await mapFn.call(thisArg, v, k++) : v);
 *   return out;
 *
 * An array iterates through the async-from-sync iterator: each element is
 * awaited (a promise element through its promise, any other value as one
 * resolved promise), and the iterator result is awaited again, which the
 * helper spells as the same microtask hops the `for await` array loop
 * takes. A source that mixes values and promises awaits each element the
 * same way, its union tag deciding. An async generator is driven directly:
 * each next() result is awaited once and its value is used as is. A
 * throwing or rejecting mapFn, and a rejected array element, close the
 * iterator before the returned promise rejects. Null when this is not an
 * `Array.fromAsync` call. */
export function lowerArrayFromAsyncCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!lowerer.isStdlibGlobal(access.expression, "Array")) return null;
  if (access.name.text !== "fromAsync") return null;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (args.length < 1 || args.length > 3 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      `Array.fromAsync with ${args.length} arguments`,
      call,
      "pass the source, an optional mapping function, and its optional thisArg",
    );
  }
  const resultT = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (resultT?.kind !== "promise" || resultT.inner.kind !== "array")
    lowerer.badType(call, lowerer.typeOf(call));
  const outT = resultT.inner;
  let source = lowerer.lowerExpr(args[0]!);
  let step: SourceStep;
  if (source.type.kind === "array") {
    step = arraySourceStep(lowerer, args[0]!, source.type.elem);
  } else if (source.type.kind === "generator" && source.type.async) {
    step = generatorSourceStep(lowerer, args[0]!, source.type);
  } else if (source.type.kind === "string") {
    // A string iterates its code points. The string is immutable, so the
    // array of code points drives the same live walk an array source takes.
    source = {
      kind: "libCall",
      fn: "str.codePoints",
      args: [source],
      type: arrayOf(STRING),
      loc,
    };
    step = arraySourceStep(lowerer, args[0]!, STRING);
  } else if (source.type.kind === "set") {
    step = setSourceStep(lowerer, args[0]!, source.type);
  } else {
    lowerer.noLowering(
      `Array.fromAsync over a value of type '${lowerer.checker.typeToString(lowerer.typeOf(args[0]!))}'`,
      args[0]!,
      "an array, a string, a Set, or an async generator is the supported source",
    );
  }
  let mapper: (IrExpr & { type: IrType & { kind: "func" } }) | null = null;
  let mapMaybe: MaybePromiseUnion | null = null;
  let mapSettledT: IrType | null = null;
  if (args[1]) {
    const callback = lowerArrayCallback(lowerer, args[1], [step.valueT], outT);
    if (callback.arity > 2)
      lowerer.noLowering("an Array.fromAsync mapping function with three parameters", args[1]);
    mapper = callback.fnArg;
    const ret = mapper.type.ret;
    if (ret.kind !== "promise" && !nonThenable(lowerer, ret)) {
      mapMaybe = promiseArmedUnionOf(lowerer, ret);
      mapSettledT = mapMaybe === null ? null : maybePromiseSettledType(lowerer, mapMaybe);
      if (mapSettledT === null || isUnitType(mapSettledT)) {
        lowerer.noLowering(
          "an Array.fromAsync mapping function whose result may be a promise or thenable",
          args[1],
          "return a value, a Promise, or a union of the two",
        );
      }
    }
  }
  const thisArg: IrExpr | null = args[2] ? lowerer.lowerExprExpecting(args[2], DYN) : null;
  const name = `%array.fromAsync.${lowerer.liftedFns.length}`;
  const context = newFnCtx(false, null, null, outT);
  context.isAsync = true;
  lowerer.fnStack.push(context);
  try {
    const src = lowerer.declareHiddenLocal("source", source.type);
    const params: IrParam[] = [{ localId: src.id, name: "source", type: source.type }];
    let mapperRef: (IrExpr & { type: IrType & { kind: "func" } }) | null = null;
    let thisRef: IrExpr | null = null;
    if (mapper) {
      const local = lowerer.declareHiddenLocal("mapFn", mapper.type);
      params.push({ localId: local.id, name: "mapFn", type: mapper.type });
      mapperRef = { kind: "varRef", localId: local.id, type: mapper.type, loc };
      const thisLocal = lowerer.declareHiddenLocal("%fromAsyncThis", DYN);
      params.push({ localId: thisLocal.id, name: "thisArg", type: DYN });
      thisRef = varRef(thisLocal.id, DYN, loc);
    }
    const out = lowerer.declareHiddenLocal("%fromAsyncOut", outT);
    const k = lowerer.declareHiddenLocal("%fromAsyncIndex", F64);
    k.mutable = true;
    const kRef = varRef(k.id, F64, loc);
    const append = (value: IrExpr): IrStmt[] => {
      const stmts: IrStmt[] = [];
      let item = value;
      if (mapperRef && thisRef) {
        const mapped: IrExpr = {
          kind: "callValue",
          callee: mapperRef,
          args: [value, kRef].slice(0, mapperRef.type.params.length),
          receiver: thisRef,
          type: mapperRef.type.ret,
          loc,
        };
        if (mapped.type.kind === "promise") {
          item = { kind: "awaitExpr", value: mapped, type: mapped.type.inner, loc };
        } else if (mapMaybe !== null && mapSettledT !== null) {
          item = maybePromiseAwaitValue(lowerer, args[1]!, mapped, mapMaybe, mapSettledT, loc);
        } else {
          // Await of a value that is not a thenable: one resolved promise.
          const held = lowerer.declareHiddenLocal("%fromAsyncMapped", mapped.type);
          stmts.push({ kind: "varDecl", localId: held.id, init: mapped, loc }, hop(loc));
          item = varRef(held.id, held.type, loc);
        }
      }
      stmts.push(arrayValueStore(lowerer, varRef(out.id, outT, loc), kRef, item, outT.elem, loc), {
        kind: "assign",
        localId: k.id,
        value: { kind: "bin", op: "+", left: kRef, right: numLit(1, loc), type: F64, loc },
        loc,
      });
      return stmts;
    };
    const body: IrStmt[] = [
      {
        kind: "varDecl",
        localId: out.id,
        init: { kind: "arrayLit", elems: [], type: outT, loc },
        loc,
      },
      { kind: "varDecl", localId: k.id, init: numLit(0, loc), loc },
      ...step.loop(varRef(src.id, source.type, loc), append, loc),
      { kind: "return", value: varRef(out.id, outT, loc), loc },
    ];
    lowerer.liftedFns.push({
      name,
      params,
      returnType: outT,
      locals: context.locals,
      body,
      async: true,
      loc,
    });
  } finally {
    lowerer.fnStack.pop();
  }
  return {
    kind: "call",
    callee: name,
    args: mapper ? [source, mapper, thisArg ?? dynUndefinedExpr(loc)] : [source],
    type: resultT,
    loc,
  };
}

function hop(loc: SrcLoc): IrStmt {
  return {
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
    loc,
  };
}

/** A value whose await takes one microtask without calling user code:
 * primitives, arrays and records without a `then` field. */
export function nonThenable(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "union") {
    const arms = lowerer.unions.get(type.unionId)?.arms;
    return arms !== undefined && arms.every((arm) => nonThenable(lowerer, arm));
  }
  if (type.kind === "record") {
    const shape = lowerer.shapes.get(type.shapeId);
    return shape !== undefined && !shape.indexValue && !shape.fields.some((f) => f.name === "then");
  }
  return (
    type.kind === "f64" ||
    type.kind === "bigint" ||
    type.kind === "string" ||
    type.kind === "bool" ||
    type.kind === "symbol" ||
    type.kind === "array" ||
    type.kind === "undefinedT" ||
    type.kind === "nullT"
  );
}

interface SourceStep {
  /** The value each step hands to the mapping function. */
  valueT: IrType;
  loop(source: IrExpr, append: (value: IrExpr) => IrStmt[], loc: SrcLoc): IrStmt[];
}

/** The async generator loop: each next() result is awaited, `done` ends
 * the loop, and the value goes to the mapping function as is (no further
 * await, unlike the async-from-sync array form). A mapping function that
 * throws or rejects closes the generator by awaiting return(); a failure
 * of that close is dropped, so the mapping error rejects the result. A
 * rejected next() does not close the generator and rejects the result on
 * the turn Node rejects it. */
function generatorSourceStep(lowerer: Lowerer, node: ts.Expression, genT: GenType): SourceStep {
  if (genT.yieldT.kind === "void") {
    lowerer.noLowering("Array.fromAsync over an async generator that never yields", node);
  }
  if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
    lowerer.noLowering(
      `Array.fromAsync over an async generator whose yields expect .next(value) ('${lowerer.fmt(genT.nextT)}')`,
      node,
    );
  }
  const recT = resultRecordOf(lowerer, genT);
  const promiseT: IrType = { kind: "promise", inner: recT };
  const fieldT = lowerer.shapes.get(recT.shapeId)!.fields.find((f) => f.name === "value")!.type;
  return {
    valueT: genT.yieldT,
    loop(source, append, loc) {
      const g = lowerer.declareHiddenLocal("%fromAsyncGenerator", genT);
      const needsClose = lowerer.declareHiddenLocal("%fromAsyncNeedsClose", BOOL);
      needsClose.mutable = true;
      const p = lowerer.declareHiddenLocal("%fromAsyncNext", promiseT);
      const r = lowerer.declareHiddenLocal("%fromAsyncResult", recT);
      r.mutable = true;
      const nextError = lowerer.declareHiddenLocal("%fromAsyncNextError", CAUGHT);
      const closeError = lowerer.declareHiddenLocal("%fromAsyncCloseError", CAUGHT);
      const gRef = varRef(g.id, genT, loc);
      const rRef = varRef(r.id, recT, loc);
      const read: IrExpr = {
        kind: "recordGet",
        obj: rRef,
        shapeId: recT.shapeId,
        field: "value",
        type: fieldT,
        loc,
      };
      const value = extractIteratorValue(lowerer, genT.yieldT, fieldT, read, loc);
      if (!value) {
        lowerer.noLowering(
          `Array.fromAsync over an async generator yielding '${lowerer.fmt(genT.yieldT)}'`,
          node,
        );
      }
      const setClose = (on: boolean): IrStmt => ({
        kind: "assign",
        localId: needsClose.id,
        value: boolLit(on, loc),
        loc,
      });
      const loop: IrStmt = {
        kind: "while",
        cond: boolLit(true, loc),
        body: [
          {
            kind: "varDecl",
            localId: p.id,
            init: { kind: "genResume", mode: "next", gen: gRef, arg: null, type: promiseT, loc },
            loc,
          },
          { kind: "varDecl", localId: r.id, init: null, loc },
          // A rejected next() rejects the result two reactions later, as
          // the rejected array element does.
          {
            kind: "tryCatch",
            tryBody: [
              {
                kind: "assign",
                localId: r.id,
                value: { kind: "awaitExpr", value: varRef(p.id, promiseT, loc), type: recT, loc },
                loc,
              },
            ],
            catchBody: [hop(loc), hop(loc), { kind: "rethrow", localId: nextError.id, loc }],
            catchLocalId: nextError.id,
            finallyBody: null,
            loc,
          },
          {
            kind: "if",
            cond: {
              kind: "recordGet",
              obj: rRef,
              shapeId: recT.shapeId,
              field: "done",
              type: BOOL,
              loc,
            },
            then: [{ kind: "break", loc }],
            else_: null,
            loc,
          },
          setClose(true),
          ...append(value!),
          setClose(false),
        ],
        loc,
      };
      const stmts: IrStmt[] = [
        { kind: "varDecl", localId: g.id, init: source, loc },
        { kind: "varDecl", localId: needsClose.id, init: boolLit(false, loc), loc },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "if",
              cond: varRef(needsClose.id, BOOL, loc),
              then: [closeGenerator(gRef, promiseT, recT, closeError.id, loc)],
              else_: null,
              loc,
            },
          ],
          loc,
        },
      ];
      return stmts;
    },
  };
}

/** Await `gen.return()`, dropping a failure of the close. */
function closeGenerator(
  gen: IrExpr,
  promiseT: IrType,
  recT: IrType,
  errorLocalId: string,
  loc: SrcLoc,
): IrStmt {
  return {
    kind: "tryCatch",
    tryBody: [
      {
        kind: "exprStmt",
        expr: {
          kind: "awaitExpr",
          value: { kind: "genResume", mode: "return", gen, arg: null, type: promiseT, loc },
          type: recT,
          loc,
        },
        loc,
      },
    ],
    catchBody: [],
    catchLocalId: errorLocalId,
    finallyBody: null,
    loc,
  };
}

/** The `for await` array loop (lowerForOf's async-from-sync form): two
 * hops per element that is not a promise, the element's own await plus
 * one hop for a promise element, two hops before the final done result,
 * and one hop to close the iterator when the body completes abruptly. An
 * array that mixes values and promises awaits each element the same way,
 * its union tag deciding, and takes the same two hops. */
function arraySourceStep(lowerer: Lowerer, node: ts.Expression, elem: IrType): SourceStep {
  const yieldedT = arrayValueType(lowerer, elem);
  let promiseTag: number | null = null;
  let maybe: MaybePromiseUnion | null = null;
  let valueT = yieldedT;
  const promiseElem = elem.kind === "promise" ? elem : null;
  if (
    promiseElem &&
    yieldedT.kind === "union" &&
    !["void", "union", "dyn", "undefinedT", "nullT"].includes(promiseElem.inner.kind)
  ) {
    promiseTag = lowerer.armTag(yieldedT.unionId, promiseElem);
    valueT = lowerer.withUndefinedArm(promiseElem.inner);
  } else if (!nonThenable(lowerer, elem)) {
    maybe = promiseArmedUnionOf(lowerer, yieldedT);
    valueT = maybe === null ? yieldedT : maybePromiseSettledType(lowerer, maybe);
    if (maybe === null || isUnitType(valueT)) {
      lowerer.noLowering(
        "Array.fromAsync over array values that may be promises or thenables",
        node,
        "use an array of values, an array of promises, or an array that mixes them",
      );
    }
  }
  return {
    valueT,
    loop(source, append, loc) {
      const arr = lowerer.declareHiddenLocal("%fromAsyncArray", source.type);
      const cursor = lowerer.declareHiddenLocal("%fromAsyncCursor", F64);
      cursor.mutable = true;
      const needsClose = lowerer.declareHiddenLocal("%fromAsyncNeedsClose", BOOL);
      needsClose.mutable = true;
      const value = lowerer.declareHiddenLocal("%fromAsyncValue", valueT);
      value.mutable = true;
      const arrRef = varRef(arr.id, source.type, loc);
      const cursorRef = varRef(cursor.id, F64, loc);
      const read = arrayValueRead(lowerer, arrRef, cursorRef, elem, loc);
      const setClose = (on: boolean): IrStmt => ({
        kind: "assign",
        localId: needsClose.id,
        value: boolLit(on, loc),
        loc,
      });
      // A rejected element rejects the next result one reaction later, and
      // Node closes the iterator before the returned promise rejects.
      const awaitInto = (awaited: IrExpr): IrStmt => {
        const error = lowerer.declareHiddenLocal("%fromAsyncNextError", CAUGHT);
        return {
          kind: "tryCatch",
          tryBody: [{ kind: "assign", localId: value.id, value: awaited, loc }],
          catchBody: [hop(loc), hop(loc), { kind: "rethrow", localId: error.id, loc }],
          catchLocalId: error.id,
          finallyBody: null,
          loc,
        };
      };
      const next: IrStmt[] = [];
      if (promiseTag !== null) {
        next.push(
          awaitInto({ kind: "awaitUnionExpr", value: read, promiseTag, type: valueT, loc }),
          hop(loc),
        );
      } else if (maybe !== null) {
        next.push(
          awaitInto(maybePromiseAwaitValue(lowerer, node, read, maybe, valueT, loc)),
          hop(loc),
        );
      } else {
        next.push({ kind: "assign", localId: value.id, value: read, loc }, hop(loc), hop(loc));
      }
      const length: IrExpr = {
        kind: "arrIntrinsic",
        method: "length",
        receiver: arrRef,
        args: [],
        type: F64,
        loc,
      };
      const loop: IrStmt = {
        kind: "for",
        init: { kind: "varDecl", localId: cursor.id, init: numLit(0, loc), loc },
        cond: boolLit(true, loc),
        update: {
          kind: "assign",
          localId: cursor.id,
          value: { kind: "bin", op: "+", left: cursorRef, right: numLit(1, loc), type: F64, loc },
          loc,
        },
        body: [
          setClose(false),
          {
            kind: "if",
            cond: { kind: "bin", op: ">=", left: cursorRef, right: length, type: BOOL, loc },
            then: [hop(loc), hop(loc), { kind: "break", loc }],
            else_: null,
            loc,
          },
          ...next,
          setClose(true),
          ...append(varRef(value.id, valueT, loc)),
        ],
        loc,
      };
      return [
        { kind: "varDecl", localId: arr.id, init: source, loc },
        { kind: "varDecl", localId: needsClose.id, init: boolLit(false, loc), loc },
        { kind: "varDecl", localId: value.id, init: null, loc },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "if",
              cond: varRef(needsClose.id, BOOL, loc),
              then: [hop(loc)],
              else_: null,
              loc,
            },
          ],
          loc,
        },
      ];
    },
  };
}

/** The `for await` Set loop: each live entry of the collection's native
 * iterator is an element, awaited through the async-from-sync form (two
 * hops per element, two before the final done result, and one to close the
 * iterator when the body completes abruptly — the array source's timing).
 * A Set that mixes values and promises awaits each entry the same way, its
 * union tag deciding. The walk stays live: the element is read through the
 * collection's typed entry intrinsic at the runtime iterator's current
 * index, so an entry the mapping function adds is seen and a deleted one
 * is skipped, exactly as Node's Set iterator behaves. */
function setSourceStep(
  lowerer: Lowerer,
  node: ts.Expression,
  collT: IrType & { kind: "set" },
): SourceStep {
  const elem = collT.elem;
  const promiseElem = elem.kind === "promise" ? elem : null;
  const maybe = promiseElem === null ? promiseArmedUnionOf(lowerer, elem) : null;
  let valueT = promiseElem === null ? elem : promiseElem.inner;
  if (promiseElem === null) {
    if (maybe !== null) valueT = maybePromiseSettledType(lowerer, maybe);
    if (maybe === null ? !nonThenable(lowerer, elem) : isUnitType(valueT)) {
      lowerer.noLowering(
        "Array.fromAsync over a Set whose values may be promises or thenables",
        node,
        "use a Set of values, a Set of promises, or a Set that mixes them",
      );
    }
  }
  return {
    valueT,
    loop(source, append, loc) {
      const coll = lowerer.declareHiddenLocal("%fromAsyncSet", collT);
      const native = lowerer.declareHiddenLocal("%fromAsyncIterator", DYN);
      const index = lowerer.declareHiddenLocal("%fromAsyncEntry", F64);
      index.mutable = true;
      const value = lowerer.declareHiddenLocal("%fromAsyncValue", valueT);
      value.mutable = true;
      const needsClose = lowerer.declareHiddenLocal("%fromAsyncNeedsClose", BOOL);
      needsClose.mutable = true;
      const collRef = varRef(coll.id, collT, loc);
      const indexRef = varRef(index.id, F64, loc);
      const setClose = (on: boolean): IrStmt => ({
        kind: "assign",
        localId: needsClose.id,
        value: boolLit(on, loc),
        loc,
      });
      const read: IrExpr = {
        kind: "setIntrinsic",
        method: "iterKey",
        receiver: collRef,
        args: [indexRef],
        type: elem,
        loc,
      };
      const awaitInto = (awaited: IrExpr): IrStmt => {
        const error = lowerer.declareHiddenLocal("%fromAsyncNextError", CAUGHT);
        return {
          kind: "tryCatch",
          tryBody: [{ kind: "assign", localId: value.id, value: awaited, loc }],
          catchBody: [hop(loc), hop(loc), { kind: "rethrow", localId: error.id, loc }],
          catchLocalId: error.id,
          finallyBody: null,
          loc,
        };
      };
      const next: IrStmt[] = [];
      if (elem.kind === "promise") {
        next.push(awaitInto({ kind: "awaitExpr", value: read, type: elem.inner, loc }), hop(loc));
      } else if (maybe !== null) {
        next.push(
          awaitInto(maybePromiseAwaitValue(lowerer, node, read, maybe, valueT, loc)),
          hop(loc),
        );
      } else {
        next.push({ kind: "assign", localId: value.id, value: read, loc }, hop(loc), hop(loc));
      }
      const loop: IrStmt = {
        kind: "while",
        cond: boolLit(true, loc),
        body: [
          setClose(false),
          {
            kind: "assign",
            localId: index.id,
            value: {
              kind: "libCall",
              fn: "dyn.collectionIteratorIndex",
              args: [varRef(native.id, DYN, loc)],
              type: F64,
              loc,
            },
            loc,
          },
          {
            kind: "if",
            cond: {
              kind: "bin",
              op: "<",
              left: indexRef,
              right: numLit(0, loc),
              type: BOOL,
              loc,
            },
            then: [hop(loc), hop(loc), { kind: "break", loc }],
            else_: null,
            loc,
          },
          ...next,
          setClose(true),
          ...append(varRef(value.id, valueT, loc)),
        ],
        loc,
      };
      return [
        { kind: "varDecl", localId: coll.id, init: source, loc },
        {
          kind: "varDecl",
          localId: native.id,
          init: {
            kind: "dynInvoke",
            recv: lowerer.coerceToExpected(collRef, DYN),
            method: "values",
            calleeName: "set.values",
            args: [],
            type: DYN,
            loc,
          },
          loc,
        },
        { kind: "varDecl", localId: needsClose.id, init: boolLit(false, loc), loc },
        { kind: "varDecl", localId: value.id, init: null, loc },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "if",
              cond: varRef(needsClose.id, BOOL, loc),
              then: [hop(loc)],
              else_: null,
              loc,
            },
          ],
          loc,
        },
      ];
    },
  };
}
