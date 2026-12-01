import { expect, test } from "vitest";
import { DYN, VOID, type IrModule, type IrType } from "../../ir/ir.js";
import { LlEmitter } from "./emitter.js";

const loc = { file: "boxed-views.ts", start: 0, end: 0 };

const SOURCE: IrType & { kind: "func" } = { kind: "func", params: [], ret: DYN };

/** A module with a marked view body (`<factory>.impl`) that boxes as the
 * function in its first capture, and its factory, whose return type is the
 * view's own signature. */
function moduleWith(factoryName: string, target: IrType): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      { name: "main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: `${factoryName}.impl`,
        params: [{ localId: "rest.0", name: "args", type: DYN }],
        returnType: VOID,
        locals: [{ id: "f.0", name: "f", type: SOURCE, mutable: false, boxed: true }],
        captures: [{ localId: "f.0", name: "f", type: SOURCE }],
        body: [],
        boxesSource: true,
        loc,
      },
      {
        name: factoryName,
        params: [{ localId: "f.0", name: "f", type: SOURCE }],
        returnType: target,
        locals: [{ id: "f.0", name: "f", type: SOURCE, mutable: false, boxed: true }],
        body: [],
        loc,
      },
    ],
  };
}

test("a view of a rest-parameter signature carries the rest ABI to the box builder", () => {
  const target: IrType & { kind: "func" } = {
    kind: "func",
    params: [],
    ret: VOID,
    rest: true,
  };
  const views = new LlEmitter(moduleWith("%fn.adapt:rest", target), {}).boxedViews();
  expect(views).toHaveLength(1);
  expect(views[0]).toMatchObject({ rest: true, params: [], ret: VOID });
  // An untyped rest ABI has no `restAbi`.
  expect(views[0]!.restAbi).toBeUndefined();
});

test("a typed rest signature keeps its trailing array in the view's parameters", () => {
  const array: IrType = { kind: "array", elem: DYN };
  const target: IrType & { kind: "func" } = {
    kind: "func",
    params: [array],
    ret: VOID,
    rest: true,
    restAbi: "typed",
  };
  const views = new LlEmitter(moduleWith("%fn.adapt:typedrest", target), {}).boxedViews();
  expect(views[0]).toMatchObject({ rest: true, restAbi: "typed", ret: VOID });
  expect(views[0]!.params).toHaveLength(1);
});

test("a fixed signature view is not mistaken for a rest one", () => {
  const target: IrType & { kind: "func" } = { kind: "func", params: [DYN], ret: VOID };
  const views = new LlEmitter(moduleWith("%fn.adapt:fixed", target), {}).boxedViews();
  expect(views).toHaveLength(1);
  expect(views[0]!.rest).toBeUndefined();
  expect(views[0]!.restAbi).toBeUndefined();
});
