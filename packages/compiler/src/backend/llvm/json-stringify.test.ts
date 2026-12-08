/* Typed JSON.stringify emission: the builders raise Node's catchable
 * "Invalid string length" RangeError for a document past SCR_STR_MAX_CAP and
 * answer the empty placeholder, which generated code never observes — so
 * every root whose width can pass the cap polls the pending exception after
 * its build (and after the pretty-print re-indent, which writes through the
 * same builder). A bounded root keeps its poll-free path. */
import { expect, test } from "vitest";
import { F64, STRING, VOID, type IrExpr, type IrModule, type IrRecordShape } from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "json-stringify.ts", start: 0, end: 1 };
const arrayOfStrings: IrExpr["type"] = { kind: "array", elem: STRING };

function stringifyModule(
  type: IrExpr["type"],
  init: IrExpr,
  indent?: string,
  records?: IrRecordShape[],
): IrModule {
  const value: IrExpr = { kind: "varRef", localId: "v", type, loc };
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    ...(records === undefined ? {} : { records }),
    functions: [
      {
        name: "main",
        loc,
        params: [],
        locals: [{ id: "v", name: "v", type, mutable: true }],
        returnType: VOID,
        body: [
          { kind: "varDecl", localId: "v", init, loc },
          {
            kind: "exprStmt",
            expr: {
              kind: "jsonStringify",
              value,
              type: STRING,
              loc,
              ...(indent === undefined ? {} : { indent }),
            },
            loc,
          },
        ],
      },
    ],
  };
}

function mainBody(ir: string): string {
  const match = /; main\n([^]*?)\n}/.exec(ir);
  if (!match) throw new Error("main was not emitted");
  return match[1]!;
}

test("a string root polls the pending exception after its build", () => {
  const body = mainBody(
    emitLlvmModule(stringifyModule(STRING, { kind: "strLit", value: "a", type: STRING, loc })),
  );
  expect(body).toContain("call ptr @scr_jb_finish(");
  // The build's result joins the frame, then the pending test unwinds.
  expect(body).toMatch(/scr_jb_finish\([^]*br i1 %[\w.]+, label %exc\.u/);
});

test("an array root polls the pending exception after its build", () => {
  const body = mainBody(
    emitLlvmModule(
      stringifyModule(arrayOfStrings, {
        kind: "arrayLit",
        elems: [],
        spreads: [],
        type: arrayOfStrings,
        loc,
      }),
    ),
  );
  expect(body).toMatch(/scr_jb_finish\([^]*br i1 %[\w.]+, label %exc\.u/);
});

test("an indexed record root polls the pending exception after its build", () => {
  // `{ [key: string]: boolean }`: the checked source keeps no undeclared
  // properties, and every value is a bounded leaf, but the serialized key
  // bytes and entry count are unbounded.
  const recordType: IrExpr["type"] = { kind: "record", shapeId: "dict" };
  const body = mainBody(
    emitLlvmModule(
      stringifyModule(
        recordType,
        { kind: "recordLit", fields: [], type: recordType, loc },
        undefined,
        [{ id: "dict", fields: [], indexValue: { kind: "bool" } }],
      ),
    ),
  );
  expect(body).toContain("call ptr @scr_jb_finish(");
  expect(body).toMatch(/scr_jb_finish\([^]*br i1 %[\w.]+, label %exc\.u/);
});

test("the pretty-print re-indent polls the pending exception it can raise", () => {
  const body = mainBody(
    emitLlvmModule(
      stringifyModule(STRING, { kind: "strLit", value: "a", type: STRING, loc }, "  "),
    ),
  );
  expect(body).toMatch(/scr_json_indent\([^]*br i1 %[\w.]+, label %exc\.u/);
});

test("a bounded root keeps its poll-free path", () => {
  const body = mainBody(
    emitLlvmModule(stringifyModule(F64, { kind: "numLit", value: 1, type: F64, loc })),
  );
  expect(body).toContain("call ptr @scr_jb_finish(");
  expect(body).not.toContain("@scr_exc_active");
});
