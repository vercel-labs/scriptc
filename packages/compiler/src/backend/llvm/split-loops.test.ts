import { expect, test } from "vitest";
import {
  STRING,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrStmt,
} from "../../ir/ir.js";
import { findSplitStreams } from "./split-loops.js";

const loc = { file: "splits.ts", start: 0, end: 0 };
const F64_LOCAL = { kind: "f64" } as const;
const ref = (id: string): IrExpr => ({ kind: "varRef", localId: id, type: STRING, loc });

/** A fixture with `count` split declarations, each followed by a cached
 * `.length` declaration: every local is a result of `source.split(",")` or
 * the length of one. */
function splits(count: number): IrFunction {
  const locals: IrLocal[] = [{ id: "source", name: "source", type: STRING, mutable: false }];
  const body: IrStmt[] = [];
  for (let index = 0; index < count; index++) {
    const id = `pieces${String(index)}`;
    const lengthId = `count${String(index)}`;
    locals.push({ id, name: id, type: { kind: "array", elem: STRING }, mutable: false });
    locals.push({ id: lengthId, name: lengthId, type: F64_LOCAL, mutable: false });
    body.push({
      kind: "varDecl",
      localId: id,
      init: {
        kind: "strIntrinsic",
        method: "split",
        receiver: ref("source"),
        args: [{ kind: "strLit", value: ",", type: STRING, loc }],
        type: { kind: "array", elem: STRING },
        loc,
      },
      loc,
    });
    body.push({
      kind: "varDecl",
      localId: lengthId,
      init: {
        kind: "arrIntrinsic",
        method: "length",
        receiver: { kind: "varRef", localId: id, type: { kind: "array", elem: STRING }, loc },
        args: [],
        type: F64_LOCAL,
        loc,
      },
      loc,
    });
  }
  return { name: "scan", params: [], locals, returnType: VOID, loc, body };
}

/** The function with every read of one of its locals counted. */
function counted(fn: IrFunction): { fn: IrFunction; reads: () => number } {
  let reads = 0;
  const locals = new Proxy(fn.locals as IrLocal[], {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return { fn: { ...fn, locals }, reads: () => reads };
}

test("the split walk reads the function's locals once, not once per declaration", () => {
  const count = 64;
  const { fn, reads } = counted(splits(count));
  const streams = findSplitStreams(fn);
  // No split result is consumed, so none becomes a cursor; the walk still asks
  // about every declaration and every cached length.
  expect([...streams.splits.keys()]).toEqual([]);
  // A scan per declaration would read the locals `count` times each; one index
  // of them reads each local once.
  expect(reads()).toBeLessThanOrEqual(8 * count);
});
