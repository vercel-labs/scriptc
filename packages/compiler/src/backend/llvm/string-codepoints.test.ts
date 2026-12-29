import { expect, test } from "vitest";
import {
  BYTES_U8,
  F64,
  STRING,
  VOID,
  arrayOf,
  type IrExpr,
  type IrModule,
  type IrType,
} from "../../ir/ir.js";
import { validateModule } from "../../ir/validate.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "string-codepoints.ir.json", start: 0, end: 0 };
const text = (): IrExpr => ({ kind: "strLit", value: "aé😀", type: STRING, loc });
const number = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
const bytesRef = (): IrExpr => ({ kind: "varRef", localId: "%g.b", type: BYTES_U8, loc });

function call(fn: string, args: IrExpr[], type: IrType): IrExpr {
  return { kind: "libCall", fn: fn as "str.cpLen", args, type, loc };
}

const CASES: readonly {
  fn: string;
  args: IrExpr[];
  type: IrType;
  declare: string;
}[] = [
  {
    fn: "str.cmpBytes",
    args: [text(), text()],
    type: F64,
    declare: "declare double @scr_str_cmp_bytes(ptr, ptr)",
  },
  { fn: "str.cpLen", args: [text()], type: F64, declare: "declare double @scr_str_cp_len(ptr)" },
  {
    fn: "str.cpAtIndex",
    args: [text(), number(1)],
    type: STRING,
    declare: "declare ptr @scr_str_cp_at_index(ptr, double)",
  },
  {
    fn: "str.cpCodeAtIndex",
    args: [text(), number(1)],
    type: F64,
    declare: "declare double @scr_str_cp_code_at_index(ptr, double)",
  },
  {
    fn: "str.cpSlice",
    args: [text(), number(0), number(2)],
    type: STRING,
    declare: "declare ptr @scr_str_cp_slice(ptr, double, double)",
  },
  {
    fn: "str.cpIndexOf",
    args: [text(), text(), number(0)],
    type: F64,
    declare: "declare double @scr_str_cp_index_of(ptr, ptr, double)",
  },
  {
    fn: "str.fromCodePoint",
    args: [number(0x1f600)],
    type: STRING,
    declare: "declare ptr @scr_str_from_code_point_one(double)",
  },
  {
    fn: "str.byteAt",
    args: [text(), number(0)],
    type: F64,
    declare: "declare double @scr_str_byte_at(ptr, double)",
  },
  {
    fn: "str.byteSlice",
    args: [text(), number(0), number(2)],
    type: STRING,
    declare: "declare ptr @scr_str_byte_slice(ptr, double, double)",
  },
  {
    fn: "str.runeAtByte",
    args: [text(), number(0)],
    type: F64,
    declare: "declare double @scr_str_rune_at_byte(ptr, double)",
  },
  {
    fn: "str.fromBytesRaw",
    args: [bytesRef()],
    type: STRING,
    declare: "declare ptr @scr_str_from_bytes_raw(ptr)",
  },
  {
    fn: "str.toBytesRaw",
    args: [text()],
    type: BYTES_U8,
    declare: "declare ptr @scr_str_to_bytes_raw(ptr)",
  },
];

test("every code-point call validates and lowers to its runtime symbol", () => {
  const module: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    globals: [{ id: "%g.b", name: "b", type: BYTES_U8, mutable: true }],
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      ...CASES.map((entry, index) => ({
        name: `c${index}`,
        params: [],
        returnType: entry.type,
        locals: [],
        body: [{ kind: "return" as const, value: call(entry.fn, entry.args, entry.type), loc }],
        loc,
      })),
    ],
  };
  expect(validateModule(module)).toEqual([]);
  const llvm = emitLlvmModule(module);
  for (const entry of CASES) expect(llvm).toContain(entry.declare);
});

/* A code-point array call can leave Node's RangeError pending (a length whose
 * inline block does not fit a 32-bit size_t), so the emitted call site must
 * test the pending exception before the array is used. Without the effect the
 * caller reads ScrArr.len through a NULL result and the error cannot reach a
 * catch. */
test("a code-point array call tests the pending exception before returning it", () => {
  const arrayType = arrayOf(STRING);
  const module: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    globals: [],
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "points",
        params: [],
        returnType: arrayType,
        locals: [],
        body: [{ kind: "return", value: call("str.codePoints", [text()], arrayType), loc }],
        loc,
      },
      {
        name: "index",
        params: [],
        returnType: F64,
        locals: [],
        body: [
          {
            kind: "return",
            value: call("str.cpIndexOf", [text(), text(), number(0)], F64),
            loc,
          },
        ],
        loc,
      },
    ],
  };
  expect(validateModule(module)).toEqual([]);
  const llvm = emitLlvmModule(module);
  const body = llvm.match(/^define internal ptr @sc_f_points\(\)[^\n]*\n[\s\S]*?^}/m)?.[0] ?? "";
  expect(body).toContain("@scr_str_code_points");
  expect(body).toMatch(/@scr_exc_(?:active|pending)/);
  // The code-point search's prefix table can fail to fit the address space
  // too; its call site checks the same RangeError.
  const search =
    llvm.match(/^define internal double @sc_f_index\(\)[^\n]*\n[\s\S]*?^}/m)?.[0] ?? "";
  expect(search).toContain("@scr_str_cp_index_of");
  expect(search).toMatch(/@scr_exc_(?:active|pending)/);
});
