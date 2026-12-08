import { expect, test } from "vitest";
import {
  BOOL,
  BYTES_U8,
  F64,
  STRING,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
} from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "bitwise-emission.ts", start: 0, end: 0 };

function fixture(): IrModule {
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
  const body: IrStmt[] = (["&", "|", "^", "<<", ">>", ">>>"] as const).map((op) => ({
    kind: "exprStmt",
    expr: { kind: "bin", op, left: num(5), right: num(3), type: F64, loc },
    loc,
  }));
  body.push({
    kind: "exprStmt",
    expr: { kind: "unary", op: "~", operand: num(5), type: F64, loc },
    loc,
  });
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [{ name: "__main", params: [], returnType: VOID, locals: [], body, loc }],
  };
}

test("LLVM emits bitwise number operators as native i32 instructions", () => {
  const llvm = emitLlvmModule(fixture());
  expect(llvm).not.toContain(["@", "scr", "_bit_"].join(""));
  expect(llvm).toMatch(/ = and i32 .*?, .*?$/m);
  expect(llvm).toMatch(/ = or i32 .*?, .*?$/m);
  expect(llvm).toMatch(/ = xor i32 .*?, .*?$/m);
  expect(llvm).toMatch(/ = shl i32 .*?, .*?$/m);
  expect(llvm).toMatch(/ = ashr i32 .*?, .*?$/m);
  expect(llvm).toMatch(/ = lshr i32 .*?, .*?$/m);
  expect(llvm).toMatch(/ = and i32 .*?, 31$/m);
  expect(llvm).toMatch(/ = xor i32 .*?, -1$/m);
  expect(llvm).toMatch(/ = uitofp i32 .*? to double$/m);
  expect(llvm).toMatch(/ = sitofp i32 .*? to double$/m);
});

test.each([32, 64] as const)(
  "string zero-length comparisons use the %i-bit byte count only",
  (bits) => {
    const receiver: IrExpr = { kind: "varRef", localId: "text", type: STRING, loc };
    const length: IrExpr = {
      kind: "strIntrinsic",
      method: "length",
      receiver,
      args: [],
      type: F64,
      loc,
    };
    const mod = fixture();
    mod.functions = [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      ...([0, 1] as const).map((number) => ({
        name: `length_${number}`,
        params: [{ name: "text", localId: "text", type: STRING }],
        returnType: BOOL,
        locals: [{ id: "text", name: "text", type: STRING, mutable: false }],
        loc,
        body: [
          {
            kind: "return" as const,
            loc,
            value: {
              kind: "bin" as const,
              op: "===" as const,
              left: length,
              right: { kind: "numLit" as const, value: number, type: F64, loc },
              type: BOOL,
              loc,
            },
          },
        ],
      })),
    ];
    const llvm = emitLlvmModule(mod, { pointerBits: bits });
    const zero = /^define internal [^\n]*@sc_[bf]+_length_0(?:\.i32)?\([^]*?^}/m.exec(llvm)![0];
    const one = /^define internal [^\n]*@sc_[bf]+_length_1(?:\.i32)?\([^]*?^}/m.exec(llvm)![0];
    expect(zero).toContain(`getelementptr inbounds i${bits}`);
    expect(zero).not.toContain("_str_utf16_len");
    expect(one).toContain("@sc_str_utf16_len");
  },
);

test("reference identity and instanceof borrow their operands", () => {
  const node = { kind: "object" as const, className: "Node" };
  const a: IrExpr = { kind: "varRef", localId: "a", type: node, loc };
  const b: IrExpr = { kind: "varRef", localId: "b", type: node, loc };
  const next: IrExpr = {
    kind: "fieldGet",
    obj: b,
    className: "Node",
    field: "next",
    type: node,
    loc,
  };
  const fn = (name: string, value: IrExpr) => ({
    name,
    params: [
      { name: "a", localId: "a", type: node },
      { name: "b", localId: "b", type: node },
    ],
    returnType: BOOL,
    locals: [
      { id: "a", name: "a", type: node, mutable: false },
      { id: "b", name: "b", type: node, mutable: false },
    ],
    loc,
    body: [{ kind: "return" as const, value, loc }],
  });
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    classes: [
      { name: "Node", fields: [{ name: "next", type: node }], methods: [], loc },
      { name: "Leaf", base: "Node", fields: [{ name: "next", type: node }], methods: [], loc },
    ],
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      fn("same", { kind: "bin", op: "===", left: a, right: next, type: BOOL, loc }),
      fn("leaf", { kind: "instanceOf", value: next, className: "Leaf", type: BOOL, loc }),
    ],
  };
  const llvm = emitLlvmModule(mod);
  for (const name of ["same", "leaf"]) {
    const body = new RegExp(
      `^define internal [^\\n]*@sc_bf_${name}(?:\\.i32)?\\([^]*?^}`,
      "m",
    ).exec(llvm)?.[0];
    expect(body, name).toBeDefined();
    expect(body, name).not.toMatch(/call ptr @sc_retain_Node/);
    expect(body, name).not.toMatch(/call void @sc_release_Node/);
  }
});

test("identity bitwise forms over a proven int32 return the operand's number", () => {
  const text: IrExpr = { kind: "varRef", localId: "text", type: STRING, loc };
  const length: IrExpr = {
    kind: "strIntrinsic",
    method: "length",
    receiver: text,
    args: [],
    type: F64,
    loc,
  };
  const x: IrExpr = { kind: "varRef", localId: "x", type: F64, loc };
  const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
  const returning = (name: string, value: IrExpr) => ({
    name,
    params: [
      { name: "text", localId: "text", type: STRING },
      { name: "x", localId: "x", type: F64 },
    ],
    returnType: F64,
    locals: [
      { id: "text", name: "text", type: STRING, mutable: false },
      { id: "x", name: "x", type: F64, mutable: false },
    ],
    loc,
    body: [{ kind: "return" as const, loc, value }],
  });
  const bin = (op: "|" | ">>>" | "&", left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op,
    left,
    right,
    type: F64,
    loc,
  });
  const mod = fixture();
  mod.functions = [
    { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
    returning("length_or", bin("|", length, zero)),
    returning("length_ushr", bin(">>>", length, zero)),
    returning("unknown_or", bin("|", x, zero)),
    returning("length_and", bin("&", length, { kind: "numLit", value: 255, type: F64, loc })),
  ];
  const llvm = emitLlvmModule(mod);
  const body = (name: string): string =>
    new RegExp(`^define internal [^\\n]*@sc_[bf]+_${name}(?:\\.i32)?\\([^]*?^}`, "m").exec(
      llvm,
    )![0];
  for (const name of ["length_or", "length_ushr"]) {
    expect(body(name)).not.toMatch(/ = (or|lshr) i32 /);
    expect(body(name)).not.toMatch(/ = [su]itofp i32 /);
    expect(body(name)).not.toContain("uint32.coerce");
  }
  // Unproven operands keep the full ToInt32; other operators still compute.
  expect(body("unknown_or")).toContain("uint32.coerce.slow");
  // The i64 conversion covers every magnitude below 2^63; only NaN, the
  // infinities and larger magnitudes take the slow block.
  expect(body("unknown_or")).toMatch(/ = fcmp oge double %\S+, 0xC3E0000000000000$/m);
  expect(body("unknown_or")).toMatch(/ = fcmp olt double %\S+, 0x43E0000000000000$/m);
  expect(body("length_and")).toMatch(/ = and i32 .*, 255$/m);
});

test("sums that only feed a bitwise conversion of int32 operands add in 32 bits", () => {
  const ref = (localId: string, type = F64): IrExpr => ({ kind: "varRef", localId, type, loc });
  const length: IrExpr = {
    kind: "strIntrinsic",
    method: "length",
    receiver: ref("text", STRING),
    args: [],
    type: F64,
    loc,
  };
  const read = (localId: string): IrExpr => ({
    kind: "bytesIntrinsic",
    method: "get",
    receiver: ref(localId, localId === "floats" ? { kind: "bytes", elem: "f64" } : BYTES_U8),
    args: [ref("x")],
    type: F64,
    loc,
    invalidNaN: true,
  });
  const bin = (op: "+" | "-" | "*" | "|" | ">>>", left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op,
    left,
    right,
    type: F64,
    loc,
  });
  const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
  const params = [
    { name: "text", localId: "text", type: STRING },
    { name: "x", localId: "x", type: F64 },
    { name: "bytes", localId: "bytes", type: BYTES_U8 },
    { name: "floats", localId: "floats", type: { kind: "bytes", elem: "f64" } as const },
  ];
  const returning = (name: string, value: IrExpr) => ({
    name,
    params,
    returnType: F64,
    locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
    loc,
    body: [{ kind: "return" as const, loc, value }],
  });
  const mod = fixture();
  mod.functions = [
    { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
    returning("proven_add", bin("|", bin("+", length, length), zero)),
    returning("proven_sub", bin(">>>", bin("-", zero, bin("+", length, length)), zero)),
    returning("read_add", bin("|", bin("+", length, read("bytes")), zero)),
    returning(
      "read_chain",
      bin("|", bin("-", bin("+", read("bytes"), length), read("bytes")), zero),
    ),
    returning(
      "code_add",
      bin(
        "|",
        bin("+", length, {
          kind: "strIntrinsic",
          method: "charCodeAt",
          receiver: ref("text", STRING),
          args: [ref("x")],
          type: F64,
          loc,
        }),
        zero,
      ),
    ),
    returning("unknown_add", bin("|", bin("+", length, ref("x")), zero)),
    returning("float_read_add", bin("|", bin("+", length, read("floats")), zero)),
    returning("product", bin("|", bin("*", length, length), zero)),
    returning("number_add", bin("+", length, read("bytes"))),
    returning(
      "read_products",
      bin(
        ">>>",
        bin(
          "+",
          bin("*", read("bytes"), { kind: "numLit", value: 77, type: F64, loc }),
          bin("*", read("bytes"), { kind: "numLit", value: 150, type: F64, loc }),
        ),
        zero,
      ),
    ),
  ];
  const llvm = emitLlvmModule(mod);
  const body = (name: string): string =>
    new RegExp(`^define internal [^\\n]*@sc_[bf]+_${name}(?:\\.i32)?\\([^]*?^}`, "m").exec(
      llvm,
    )![0];
  // Wrapping 32-bit arithmetic, never `nsw`: the exact sum may leave int32.
  expect(body("proven_add")).toMatch(/ = add i32 /);
  expect(body("proven_sub")).toMatch(/ = sub i32 /);
  for (const name of ["proven_add", "proven_sub", "read_add", "read_chain", "code_add"]) {
    expect(body(name), name).not.toMatch(/ = (add|sub) nsw i32 /);
    expect(body(name), name).not.toContain("uint32.coerce");
  }
  // A NaN-coded read converts to 0 through the sum: the result selects 0
  // unless every NaN-coded operand is ordered. A read's own validity bit
  // tells, so the number is not compared.
  expect(body("read_add")).toMatch(/ = phi i1 \[ true, /);
  expect(body("read_add")).not.toMatch(/fcmp ord/);
  expect(body("read_add")).toMatch(/ = add i32 /);
  expect(body("read_add")).toMatch(/ = select i1 .*, i32 .*, i32 0$/m);
  expect(body("read_chain")).toMatch(/ = and i1 /);
  expect(body("read_chain")).toMatch(/ = sub i32 /);
  // A code unit without an integer view converts once, behind the same test.
  expect(body("code_add")).toMatch(/ = fcmp ord double .*, 0\.0$/m);
  expect(body("code_add")).toMatch(/ = fptosi double .* to i32$/m);
  expect(body("code_add")).toMatch(/ = select i1 .*, i32 .*, i32 0$/m);
  // Unproven, fractional-capable and multiplied operands keep the double
  // arithmetic and the full ToInt32; a sum used as a number adds nothing.
  for (const name of ["unknown_add", "float_read_add", "product"]) {
    expect(body(name), name).toContain("uint32.coerce.slow");
    expect(body(name), name).not.toMatch(/ = (add|mul) i32 /);
  }
  expect(body("number_add")).not.toMatch(/ = add i32 |fcmp ord/);
  // Products of NaN-coded reads and constants are exact integers or NaN, so
  // their sum adds in 32 bits too, selected by the reads' validity bits.
  expect(body("read_products")).toMatch(/ = mul i32 /);
  expect(body("read_products")).toMatch(/ = add i32 /);
  expect(body("read_products")).not.toContain("uint32.coerce");
  expect(body("read_products")).not.toMatch(/fcmp ord/);
});

test.each([32, 64] as const)(
  "tagged-template string arrays keep 8-byte slots without states on %i-bit targets",
  (bits) => {
    const strings: IrExpr = {
      kind: "templateStrings",
      key: "site",
      cooked: ["a", "b", "c"],
      type: { kind: "array", elem: STRING },
      loc,
    };
    const mod = fixture();
    mod.functions[0]!.body = [{ kind: "exprStmt", expr: strings, loc }];
    const llvm = emitLlvmModule(mod, { pointerBits: bits });
    const site = /^@(sc_tsa_\d+)_data = internal constant .*$/m.exec(llvm)!;
    const data = site[0];
    // The runtime reads each slot as 8 bytes; an array without states
    // (`spare` 0 in its header) has no state bytes after them.
    if (bits === 64) expect(data).toMatch(/^\S+ = internal constant \[3 x ptr\] /);
    else {
      expect(data).toMatch(/^\S+ = internal constant \[3 x <\{ ptr, i32 \}>\] /);
      expect(data.match(/<\{ ptr @\S+, i32 0 \}>/g)).toHaveLength(3);
    }
    expect(data).not.toContain("x i8]");
    expect(llvm).toMatch(
      new RegExp(
        `^@${site[1]} = internal global %ScrArr \\{ i\\d+ -1, i32 3, i32 3, i8 2, i8 0, i16 0, i32 3, `,
        "m",
      ),
    );
  },
);

test("string reads of a scan receiver load it inline where emitted code can address it", () => {
  const receiver: IrExpr = { kind: "varRef", localId: "text", type: STRING, loc };
  const mod = fixture();
  mod.functions = [
    { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
    {
      name: "units",
      params: [{ name: "text", localId: "text", type: STRING }],
      returnType: F64,
      locals: [{ id: "text", name: "text", type: STRING, mutable: false }],
      loc,
      body: [
        {
          kind: "return",
          loc,
          value: { kind: "strIntrinsic", method: "length", receiver, args: [], type: F64, loc },
        },
      ],
    },
  ];
  const helper = (llvm: string): string =>
    /^define internal double @sc_str_utf16_len\([^]*?^}/m.exec(llvm)![0];
  const plain = emitLlvmModule(mod);
  expect(plain).toContain("@scr_str_scan = external global");
  expect(helper(plain)).toContain("%scan.same");
  // ELF worker executables keep the receiver in the thread's static TLS block.
  const elf = emitLlvmModule(
    { ...mod, workers: true },
    { targetTriple: "x86_64-unknown-linux-gnu" },
  );
  expect(elf).toContain("@scr_str_scan = external thread_local(localexec) global");
  expect(helper(elf)).toContain("%scan.same");
  // Darwin worker executables leave every non-ASCII read to the runtime.
  const darwin = emitLlvmModule(
    { ...mod, workers: true },
    { targetTriple: "arm64-apple-macosx14.0.0" },
  );
  expect(darwin).not.toContain("@scr_str_scan");
  expect(helper(darwin)).not.toContain("%scan.same");
});

test("a bitwise conversion of a constant-divisor quotient divides in integers", () => {
  const ref = (localId: string, type = F64): IrExpr => ({ kind: "varRef", localId, type, loc });
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
  const text: IrExpr = ref("text", STRING);
  const length: IrExpr = {
    kind: "strIntrinsic",
    method: "length",
    receiver: text,
    args: [],
    type: F64,
    loc,
  };
  const div = (left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op: "/",
    left,
    right,
    type: F64,
    loc,
  });
  const bin = (op: "|" | "&" | ">>>" | "<<", left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op,
    left,
    right,
    type: F64,
    loc,
  });
  const returning = (name: string, value: IrExpr) => ({
    name,
    params: [
      { name: "text", localId: "text", type: STRING },
      { name: "x", localId: "x", type: F64 },
    ],
    returnType: F64,
    locals: [
      { id: "text", name: "text", type: STRING, mutable: false },
      { id: "x", name: "x", type: F64, mutable: false },
    ],
    loc,
    body: [{ kind: "return" as const, loc, value }],
  });
  const mod = fixture();
  mod.functions = [
    { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
    returning("literal", bin("|", div(num(10), num(3)), num(0))),
    returning("length", bin("|", div(length, num(2)), num(0))),
    returning("zero_divisor", bin("|", div(num(10), num(0)), num(0))),
    returning("fractional_divisor", bin("|", div(num(10), num(2.5)), num(0))),
    returning("unknown_dividend", bin("|", div(ref("x"), num(3)), num(0))),
    returning("unsigned_shift", bin(">>>", div(num(10), num(3)), num(0))),
    returning("and_all_ones", bin("&", div(num(10), num(3)), num(-1))),
    // 2 ** 64 is an integer as a double but not exactly representable in
    // the i64 constant the instruction takes; it truncates to 0 there.
    returning("huge_divisor", bin("|", div(num(10), num(2 ** 64)), num(0))),
    // A shift count on the RIGHT is the identity conversion; a literal on
    // the LEFT is the shifted value, so `0 << (10 / 3)` is `0 << 3`.
    returning("left_literal", bin("<<", num(0), div(num(10), num(3)))),
    returning("left_literal_32", bin("<<", num(32), div(num(10), num(3)))),
    returning("shift_count_zero", bin("<<", div(num(10), num(3)), num(0))),
  ];
  const llvm = emitLlvmModule(mod);
  const body = (name: string): string =>
    new RegExp(`^define internal [^\\n]*@sc_[bf]+_${name}(?:\\.i32)?\\([^]*?^}`, "m").exec(
      llvm,
    )![0];
  // ToInt32 of a real quotient truncates toward zero, which integer
  // division does, so no floating-point division is emitted at all.
  for (const name of ["literal", "length", "and_all_ones"]) {
    expect(body(name)).toMatch(/ = sdiv i64 .*, (?:2|3)$/m);
    expect(body(name)).not.toMatch(/ = fdiv double /);
  }
  // Every other shape keeps the ToInt32 of the real quotient.
  for (const name of [
    "zero_divisor",
    "fractional_divisor",
    "unknown_dividend",
    "unsigned_shift",
    "huge_divisor",
    "left_literal",
    "left_literal_32",
  ]) {
    expect(body(name)).toMatch(/ = fdiv double /);
    expect(body(name)).not.toMatch(/ = sdiv i64 /);
  }
  // The shift count on the right is the identity conversion.
  expect(body("shift_count_zero")).toMatch(/ = sdiv i64 10, 3$/m);
});

test("a quotient conversion evaluates a side-effecting dividend once", () => {
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
  const arr = (): IrExpr => ({
    kind: "varRef",
    localId: "a",
    type: { kind: "array", elem: F64 },
    loc,
  });
  const push = (value: IrExpr): IrExpr => ({
    kind: "arrIntrinsic",
    method: "push",
    receiver: arr(),
    args: [value],
    type: F64,
    loc,
  });
  const value: IrExpr = {
    kind: "bin",
    op: "|",
    left: {
      kind: "bin",
      op: "/",
      left: push(num(1)),
      right: num(2),
      type: F64,
      loc,
    },
    right: num(0),
    type: F64,
    loc,
  };
  const mod = fixture();
  mod.functions = [
    { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
    {
      name: "push_once",
      params: [],
      returnType: F64,
      locals: [{ id: "a", name: "a", type: { kind: "array", elem: F64 }, mutable: true }],
      loc,
      body: [{ kind: "return" as const, loc, value }],
    },
  ];
  const llvm = emitLlvmModule(mod);
  const body = /^define internal [^\n]*@sc_[bf]+_push_once(?:\.i32)?\([^]*?^}/m.exec(llvm)![0];
  // The push's range is not proven, so the conversion falls back to the
  // real quotient; the dividend must still be pushed exactly once.
  expect(body.match(/@scr_arr_push_f64/g)).toHaveLength(1);
  expect(body).toMatch(/ = fdiv double /);
});

test("an integral store with a bounded product converts through one i64", () => {
  // out[x] = src[x] + src[x] * src[x], both Int32Array: the product may pass
  // the exact-integer range but stays below 2^63, so the store needs no
  // ToUint32 range branch — the i64 conversion's low 32 bits are the value.
  const i32s = { kind: "bytes", elem: "i32" } as const;
  const ref = (localId: string, type: typeof i32s | typeof F64): IrExpr => ({
    kind: "varRef",
    localId,
    type,
    loc,
  });
  const read = (): IrExpr => ({
    kind: "bytesIntrinsic",
    method: "get",
    receiver: ref("src", i32s),
    args: [ref("x", F64)],
    type: F64,
    loc,
    invalidNaN: true,
  });
  const value: IrExpr = {
    kind: "bin",
    op: "+",
    left: read(),
    right: { kind: "bin", op: "*", left: read(), right: read(), type: F64, loc },
    type: F64,
    loc,
  };
  const mod = fixture();
  mod.functions = [
    { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
    {
      name: "store",
      params: [
        { name: "out", localId: "out", type: i32s },
        { name: "src", localId: "src", type: i32s },
        { name: "x", localId: "x", type: F64 },
      ],
      returnType: VOID,
      locals: [
        { id: "out", name: "out", type: i32s, mutable: false },
        { id: "src", name: "src", type: i32s, mutable: false },
        { id: "x", name: "x", type: F64, mutable: false },
      ],
      loc,
      body: [{ kind: "bytesSet", arr: ref("out", i32s), index: ref("x", F64), value, loc }],
    },
  ];
  const llvm = emitLlvmModule(mod);
  const body = /^define internal [^\n]*@sc_bf_store(?:\.i32)?\([^]*?^}/m.exec(llvm)![0];
  expect(body).not.toContain("uint32.coerce.slow");
  expect(body).toContain("fptosi double");
  expect(body).toContain("to i64");
  expect(body).toMatch(/ = select i1 .*, i32 .*, i32 0$/m);
});
