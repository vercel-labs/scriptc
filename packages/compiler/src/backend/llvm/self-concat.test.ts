/* Self-append catch state: `s += suffix` lowers to "unlink the destination so
 * the concat can append in place", and the concat can raise the catchable
 * "Invalid string length" RangeError. The assignment then never happens, so
 * the unwind path must leave the destination at the value it had when the
 * right-hand side finished: a catch, or another reader of the object, sees it
 * unchanged. These cases pin that cold path in the emitted IR. */
import { expect, test } from "vitest";
import { F64, STRING, VOID, type IrExpr, type IrModule, type IrStmt } from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "self-concat.ts", start: 0, end: 1 };
const text = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
const ref = (localId: string): IrExpr => ({ kind: "varRef", localId, type: STRING, loc });

/** `let s = "a"; s = s + <value>; s;` as a module whose `main` returns void. */
function selfAppend(value: IrExpr): IrModule {
  const body: IrStmt[] = [
    { kind: "varDecl", localId: "s", init: text("a"), loc },
    { kind: "assign", localId: "s", value, loc },
    { kind: "exprStmt", expr: ref("s"), loc },
  ];
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        loc,
        params: [],
        locals: [{ id: "s", name: "s", type: STRING, mutable: true }],
        returnType: VOID,
        body,
      },
    ],
  };
}

function mainBody(ir: string): string {
  const match = /; main\n([^]*?)\n}/.exec(ir);
  if (!match) throw new Error("main was not emitted");
  return match[1]!;
}

test("a local self-append the suffix cannot rebind hands its value back on failure", () => {
  const body = mainBody(
    emitLlvmModule(
      selfAppend({ kind: "strConcat", left: ref("s"), right: text("b"), type: STRING, loc }),
    ),
  );
  // The append still consumes the binding's own reference.
  expect(body).toContain("call ptr @scr_str_concat_move(");
  // On a successful concat the result moves into the binding...
  expect(body).toMatch(/exc\.k\d+:\n  store ptr %[\w.]+, ptr %sc_l_s/);
  // ... and on a failed one the value the call hands back does.
  expect(body).toMatch(/exc\.u\d+:\n  store ptr %[\w.]+, ptr %sc_l_s/);
});

test("a self-append the suffix may rebind restores only an untouched destination", () => {
  const body = mainBody(
    emitLlvmModule(
      selfAppend({ kind: "strConcat", left: ref("s"), right: ref("s"), type: STRING, loc }),
    ),
  );
  // `s = s + s` mentions the binding, so the snapshot path takes it.
  expect(body).toContain("call ptr @scr_str_concat(");
  expect(body).not.toContain("call ptr @scr_str_concat_move(");
  // The unlink leaves null in the slot: while that is still there, the
  // destination takes a reference of its own to the snapshot.
  expect(body).toMatch(/icmp eq ptr %[\w.]+, null/);
  expect(body).toMatch(
    /self\.restore\d*:\n  %[\w.]+ = call ptr @scr_str_retain_v\(ptr %[\w.]+\)\n  store ptr %[\w.]+, ptr %sc_l_s/,
  );
  // A suffix that rebound the binding left its own value there: the branch
  // that sees it stores nothing.
  expect(body).toMatch(/self\.rebound\d*:\n  br label %self\.restored\d+/);
});

test("a borrowing self-append releases the concat result on the unwind", () => {
  const body = mainBody(
    emitLlvmModule(
      selfAppend({ kind: "strConcat", left: ref("s"), right: ref("s"), type: STRING, loc }),
    ),
  );
  // The concat returns a fresh +1 (the in-place append may alias the
  // snapshot). It joins the frame before the pending test, so the cold path
  // that a worker termination request takes after a successful concat
  // releases it beside the snapshot.
  const raw = /(%[\w.]+) = call ptr @scr_str_concat\(ptr %[\w.]+, ptr %[\w.]+\)/.exec(body)?.[1];
  expect(raw).toBeDefined();
  const cold = (body.split(/self\.restored\d+:/)[1] ?? "").split("\n").slice(0, 4).join("\n");
  expect(cold).toContain(`call void @scr_str_release(ptr ${raw})`);
});

test("an element self-append restores the element its unlink let go of", () => {
  const arrType: IrExpr["type"] = { kind: "array", elem: STRING };
  const arr: IrExpr = { kind: "varRef", localId: "a", type: arrType, loc };
  const index: IrExpr = { kind: "varRef", localId: "i", type: F64, loc };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        loc,
        params: [],
        locals: [
          { id: "a", name: "a", type: arrType, mutable: true },
          { id: "i", name: "i", type: F64, mutable: true },
        ],
        returnType: VOID,
        body: [
          {
            kind: "varDecl",
            localId: "a",
            init: { kind: "arrayLit", elems: [text("x")], type: arrType, loc },
            loc,
          },
          {
            kind: "varDecl",
            localId: "i",
            init: { kind: "numLit", value: 0, type: F64, loc },
            loc,
          },
          {
            kind: "arraySet",
            arr,
            index,
            value: {
              kind: "strConcat",
              left: { kind: "arrayGet", arr, index, type: STRING, loc },
              right: text("b"),
              type: STRING,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
  const body = mainBody(emitLlvmModule(mod));
  expect(body).toContain("call ptr @scr_str_concat(");
  // The unlink leaves the empty-string placeholder in the slot; the cold
  // path restores the element only while the slot still holds it.
  expect(body).toMatch(
    /arr\.restore\d*:\n  %[\w.]+ = getelementptr[^]*icmp eq ptr %[\w.]+, @sc_lit_/,
  );
  expect(body).toMatch(
    /arr\.restore\.take\d*:\n  %[\w.]+ = call ptr @scr_str_retain_v\(ptr %[\w.]+\)\n  store ptr/,
  );
});

/** A suffix that rebinds the destination as a side effect, then yields "b":
 * `(s = "z", "b")` for a local, or the field/element form built below. */
const rebindThenText = (rebind: IrStmt): IrExpr => ({
  kind: "seqExpr",
  stmts: [rebind],
  result: text("b"),
  type: STRING,
  loc,
});

test("a local self-append unlinks only the snapshot it still holds", () => {
  const body = mainBody(
    emitLlvmModule(
      selfAppend({
        kind: "strConcat",
        left: ref("s"),
        right: rebindThenText({ kind: "assign", localId: "s", value: text("z"), loc }),
        type: STRING,
        loc,
      }),
    ),
  );
  // The destination is compared with the snapshot before the unlink: a
  // suffix that rebound it keeps its own value on both the throw and the
  // successful store.
  expect(body).toMatch(/icmp eq ptr %[\w.]+, %[\w.]+/);
  expect(body).toMatch(/br i1 %[\w.]+, label %self\.unlink\d*, label %self\.kept\d*/);
  expect(body).toMatch(
    /self\.rebound\.release\d*:\n  %[\w.]+ = load ptr, ptr %sc_l_s[^]*call void @scr_str_release\(/,
  );
});

test("a field self-append unlinks only the snapshot it still holds", () => {
  const recType: IrExpr["type"] = { kind: "record", shapeId: "row" };
  const obj: IrExpr = { kind: "varRef", localId: "o", type: recType, loc };
  const field: IrExpr = { kind: "recordGet", obj, shapeId: "row", field: "f", type: STRING, loc };
  const value: IrExpr = {
    kind: "strConcat",
    left: field,
    right: rebindThenText({
      kind: "recordSet",
      obj,
      shapeId: "row",
      field: "f",
      value: text("z"),
      loc,
    }),
    type: STRING,
    loc,
  };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    records: [{ id: "row", fields: [{ name: "f", type: STRING }] }],
    functions: [
      {
        name: "main",
        loc,
        params: [],
        locals: [{ id: "o", name: "o", type: recType, mutable: true }],
        returnType: VOID,
        body: [
          {
            kind: "varDecl",
            localId: "o",
            init: {
              kind: "recordLit",
              fields: [{ name: "f", value: text("a") }],
              type: recType,
              loc,
            },
            loc,
          },
          { kind: "recordSet", obj, shapeId: "row", field: "f", value, loc },
        ],
      },
    ],
  };
  const body = mainBody(emitLlvmModule(mod));
  expect(body).toMatch(/icmp eq ptr %[\w.]+, %[\w.]+/);
  expect(body).toMatch(/br i1 %[\w.]+, label %self\.field\.unlink\d*, label %self\.field\.kept\d*/);
  // The field's own value is replaced (and released) through replaceField.
  expect(body).toMatch(/self\.field\.restore\d*:/);
});

test("a dense-element self-append gates its restore on the unlink swap", () => {
  const arrType: IrExpr["type"] = { kind: "array", elem: STRING };
  const arr: IrExpr = { kind: "varRef", localId: "a", type: arrType, loc };
  const index: IrExpr = { kind: "varRef", localId: "i", type: F64, loc };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        loc,
        params: [],
        locals: [
          { id: "a", name: "a", type: arrType, mutable: true },
          { id: "i", name: "i", type: F64, mutable: true },
        ],
        returnType: VOID,
        body: [
          {
            kind: "varDecl",
            localId: "a",
            init: { kind: "arrayLit", elems: [text("x")], type: arrType, loc },
            loc,
          },
          {
            kind: "varDecl",
            localId: "i",
            init: { kind: "numLit", value: 0, type: F64, loc },
            loc,
          },
          {
            kind: "arraySet",
            arr,
            index,
            value: {
              kind: "strConcat",
              left: { kind: "arrayGet", arr, index, type: STRING, loc },
              // The suffix writes the interned "" to the slot: the restore
              // must not mistake that real value for the unlink placeholder.
              right: rebindThenText({ kind: "arraySet", arr, index, value: text(""), loc }),
              type: STRING,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
  const body = mainBody(emitLlvmModule(mod));
  expect(body).toMatch(/alloca i1 ; dense self-append unlinked its element/);
  expect(body).toMatch(/arr\.unlink\.swap\d*:\n  store i1 true, ptr/);
  expect(body).toMatch(
    /br i1 %[\w.]+, label %arr\.self\.restore\d*, label %arr\.self\.restored\d*/,
  );
});
