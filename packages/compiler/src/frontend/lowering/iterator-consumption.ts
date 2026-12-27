import { dynUndefinedExpr, numLit, varRef } from "../../ir/build.js";
import {
  BOOL,
  DYN,
  F64,
  STRING,
  type IrExpr,
  type IrLocal,
  type IrStmt,
  type SrcLoc,
} from "../../ir/ir.js";
import type { Lowerer } from "./lowerer.js";

/** A for-of over a checked-dynamic value that is an array whose
 * Symbol.iterator and iterator next are still builtin steps the array itself by
 * index, as the array iterator's next() would, instead of allocating that
 * iterator (scr_dyn_array_iter.c). `fast` says the loop took this path; the
 * iterator local then holds the array, and `index` is the next position. */
export interface ArrayLoop {
  readonly fast: IrLocal;
  readonly index: IrLocal;
}

export function arrayLoop(lowerer: Lowerer): ArrayLoop {
  const index = lowerer.declareHiddenLocal("%dofIndex", F64);
  index.mutable = true;
  return { fast: lowerer.declareHiddenLocal("%dofArray", BOOL), index };
}

/** Declares the loop's iterator: `open(source)`'s iterator, or with an
 * array loop, the array itself when scr_dyn_array_iter_fast admits it. The
 * test reads no member, so a value it declines opens exactly as before. */
export function openIterator(
  lowerer: Lowerer,
  array: ArrayLoop | null,
  iterator: IrLocal,
  iterable: IrExpr,
  open: (source: IrExpr) => IrExpr,
  loc: SrcLoc,
): IrStmt[] {
  if (array === null) return [{ kind: "varDecl", localId: iterator.id, init: open(iterable), loc }];
  const stmts: IrStmt[] = [];
  let source = iterable;
  if (iterable.kind !== "varRef") {
    const held = lowerer.declareHiddenLocal("%dofSource", DYN);
    stmts.push({ kind: "varDecl", localId: held.id, init: iterable, loc });
    source = varRef(held.id, DYN, loc);
  }
  stmts.push(
    {
      kind: "varDecl",
      localId: array.fast.id,
      init: { kind: "libCall", fn: "dyn.arrayIterFast", args: [source], type: BOOL, loc },
      loc,
    },
    { kind: "varDecl", localId: array.index.id, init: numLit(0, loc), loc },
    {
      kind: "varDecl",
      localId: iterator.id,
      init: {
        kind: "ternary",
        cond: varRef(array.fast.id, BOOL, loc),
        then: source,
        else_: open(source),
        type: DYN,
        loc,
      },
      loc,
    },
  );
  return stmts;
}

/** Skip the next read only after the guard proved the builtin is captured. */
export function iteratorNext(array: ArrayLoop | null, read: IrExpr, loc: SrcLoc): IrExpr {
  if (array === null) return read;
  return {
    kind: "ternary",
    cond: varRef(array.fast.id, BOOL, loc),
    then: dynUndefinedExpr(loc),
    else_: read,
    type: DYN,
    loc,
  };
}

/** On abrupt close, restore the iterator at its next position before the
 * live return lookup, which may run an accessor with this iterator as this. */
export function iteratorForClose(array: ArrayLoop, iterator: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "ternary",
    cond: varRef(array.fast.id, BOOL, loc),
    then: {
      kind: "libCall",
      fn: "dyn.arrayIterResume",
      args: [iterator, varRef(array.index.id, F64, loc)],
      type: DYN,
      loc,
    },
    else_: iterator,
    type: DYN,
    loc,
  };
}

/** The iterator and captured next method stay fixed for this consumption.
 * Custom methods keep emitted dispatch, including native class accessors. */
export function iteratorCanStep(iterator: IrExpr, next: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.iteratorCanStep", args: [iterator, next], type: BOOL, loc };
}

/** Consume a value and update done without exposing a builtin result object.
 * The fallback reads done before value and never reads value on completion.
 * Callers retain their existing IteratorClose and abrupt-completion rules. */
export function iteratorValue(
  lowerer: Lowerer,
  iterator: IrExpr,
  next: IrExpr,
  fast: IrExpr,
  done: IrLocal,
  loc: SrcLoc,
  calleeName: string,
  array: ArrayLoop | null = null,
): IrExpr {
  const native = lowerer.declareHiddenLocal("%nativeIteratorValue", DYN);
  const result = lowerer.declareHiddenLocal("%iteratorResult", DYN);
  const get = (key: string): IrExpr => ({
    kind: "dynKeyGet",
    value: varRef(result.id, DYN, loc),
    key: { kind: "strLit", value: key, type: STRING, loc },
    type: DYN,
    loc,
  });
  const protocol: IrExpr = {
    kind: "ternary",
    cond: fast,
    type: DYN,
    loc,
    then: {
      kind: "seqExpr",
      type: DYN,
      loc,
      stmts: [
        {
          kind: "varDecl",
          localId: native.id,
          init: { kind: "libCall", fn: "dyn.iteratorStep", args: [iterator], type: DYN, loc },
          loc,
        },
        {
          kind: "assign",
          localId: done.id,
          value: { kind: "libCall", fn: "dyn.iteratorStepDone", args: [iterator], type: BOOL, loc },
          loc,
        },
      ],
      result: varRef(native.id, DYN, loc),
    },
    else_: {
      kind: "seqExpr",
      type: DYN,
      loc,
      stmts: [
        {
          kind: "varDecl",
          localId: result.id,
          init: {
            kind: "libCall",
            fn: "dyn.iteratorResult",
            args: [
              {
                kind: "dynCall",
                callee: next,
                receiver: iterator,
                calleeName,
                args: [],
                type: DYN,
                loc,
              },
            ],
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "assign",
          localId: done.id,
          value: { kind: "dynTest", test: "truthy", value: get("done"), type: BOOL, loc },
          loc,
        },
      ],
      result: {
        kind: "ternary",
        cond: varRef(done.id, BOOL, loc),
        then: dynUndefinedExpr(loc),
        else_: get("value"),
        type: DYN,
        loc,
      },
    },
  };
  if (array === null) return protocol;
  // The array loop's step: the element at the index, or completion once the
  // index reaches the live length, published after any getter returned.
  const element = lowerer.declareHiddenLocal("%arrayIteratorValue", DYN);
  const index = varRef(array.index.id, F64, loc);
  return {
    kind: "ternary",
    cond: varRef(array.fast.id, BOOL, loc),
    type: DYN,
    loc,
    then: {
      kind: "seqExpr",
      type: DYN,
      loc,
      stmts: [
        {
          kind: "varDecl",
          localId: element.id,
          init: {
            kind: "libCall",
            fn: "dyn.arrayIterAt",
            args: [iterator, index],
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "assign",
          localId: done.id,
          value: { kind: "libCall", fn: "dyn.arrayIterDone", args: [], type: BOOL, loc },
          loc,
        },
        {
          kind: "assign",
          localId: array.index.id,
          value: { kind: "bin", op: "+", left: index, right: numLit(1, loc), type: F64, loc },
          loc,
        },
      ],
      result: varRef(element.id, DYN, loc),
    },
    else_: protocol,
  };
}
