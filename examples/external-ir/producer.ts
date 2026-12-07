/* A tiny producer for a toy language: its programs lower to scriptc IR.
 *
 * The toy language is deliberately small — arithmetic expressions, one
 * counted loop, string concatenation, and one struct — but every program
 * becomes a complete IrModule with its own functions, locals and records.
 * That is the shape a real producer emits: the module says exactly what the
 * program does, and the envelope (build.ts) adds the format version, the
 * runtime ABI range and the capability groups.
 *
 * Run `build.ts` to turn each program into a native binary. */
import type {
  IrExpr,
  IrFunction,
  IrLocal,
  IrModule,
  IrRecordShape,
  IrStmt,
  IrType,
  SrcLoc,
} from "@scriptc/experimental/ir";

const loc: SrcLoc = { file: "toy.toy", start: 0, end: 0 };
const F64: IrType = { kind: "f64" };
const STRING: IrType = { kind: "string" };
const BOOL: IrType = { kind: "bool" };
const VOID: IrType = { kind: "void" };

/** A numeric expression in the toy language. */
export type NumericExpr =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "add"; readonly left: NumericExpr; readonly right: NumericExpr }
  | { readonly kind: "multiply"; readonly left: NumericExpr; readonly right: NumericExpr };

/** One of the toy programs the producer knows how to compile. */
export type ToyProgram =
  | { readonly name: string; readonly kind: "printNumber"; readonly value: NumericExpr }
  | { readonly name: string; readonly kind: "loopSum"; readonly count: number }
  | { readonly name: string; readonly kind: "printStrings"; readonly parts: readonly string[] }
  | { readonly name: string; readonly kind: "printStruct"; readonly x: number; readonly y: number };

function num(value: number): IrExpr {
  return { kind: "numLit", value, type: F64, loc };
}

function str(value: string): IrExpr {
  return { kind: "strLit", value, type: STRING, loc };
}

function numeric(expr: NumericExpr): IrExpr {
  switch (expr.kind) {
    case "number":
      return num(expr.value);
    case "add":
      return { kind: "bin", op: "+", left: numeric(expr.left), right: numeric(expr.right), type: F64, loc };
    case "multiply":
      return { kind: "bin", op: "*", left: numeric(expr.left), right: numeric(expr.right), type: F64, loc };
  }
}

/** A runtime call that takes an f64 and answers its decimal text. */
function textOf(value: IrExpr): IrExpr {
  return { kind: "libCall", fn: "num.toFixed0", args: [value], type: STRING, loc };
}

function concat(left: IrExpr, right: IrExpr): IrExpr {
  return { kind: "strConcat", left, right, type: STRING, loc };
}

/** Write one line to standard output. process.stdoutWrite takes a string
 * and reports whether the write was accepted. */
function writeLine(text: IrExpr): IrStmt {
  return {
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "process.stdoutWrite", args: [concat(text, str("\n"))], type: BOOL, loc },
    loc,
  };
}

function mainFunction(body: IrStmt[], locals: IrLocal[] = []): IrFunction {
  return {
    name: "main",
    params: [],
    locals,
    returnType: VOID,
    body,
    loc,
  };
}

function module(functions: IrFunction[], records?: IrRecordShape[]): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions,
    ...(records === undefined ? {} : { records }),
  };
}

function printNumber(value: IrExpr): IrModule {
  return module([mainFunction([writeLine(textOf(value))])]);
}

function printStrings(parts: readonly string[]): IrModule {
  if (parts.length === 0) throw new Error("printStrings needs at least one part");
  let text: IrExpr = str(parts[0]!);
  for (const part of parts.slice(1)) text = concat(text, str(part));
  return module([mainFunction([writeLine(text)])]);
}

/** `sum = 0; for (i = 0; i < count; i++) sum += i;` then print sum. */
function loopSum(count: number): IrModule {
  const index: IrLocal = { id: "i.0", name: "i", type: F64, mutable: true };
  const total: IrLocal = { id: "sum.0", name: "sum", type: F64, mutable: true };
  const indexRef = (): IrExpr => ({ kind: "varRef", localId: index.id, type: F64, loc });
  const totalRef = (): IrExpr => ({ kind: "varRef", localId: total.id, type: F64, loc });
  const body: IrStmt[] = [
    { kind: "varDecl", localId: index.id, init: num(0), loc },
    { kind: "varDecl", localId: total.id, init: num(0), loc },
    {
      kind: "while",
      cond: { kind: "bin", op: "<", left: indexRef(), right: num(count), type: BOOL, loc },
      body: [
        {
          kind: "assign",
          localId: total.id,
          value: { kind: "bin", op: "+", left: totalRef(), right: indexRef(), type: F64, loc },
          loc,
        },
        {
          kind: "assign",
          localId: index.id,
          value: { kind: "bin", op: "+", left: indexRef(), right: num(1), type: F64, loc },
          loc,
        },
      ],
      loc,
    },
  ];
  body.push(writeLine(textOf(totalRef())));
  return module([mainFunction(body, [index, total])]);
}

/** One record shape `{ x: number; y: number }`, built, read and printed. */
function printStruct(x: number, y: number): IrModule {
  const shape: IrRecordShape = {
    id: "r0",
    fields: [
      { name: "x", type: F64 },
      { name: "y", type: F64 },
    ],
    declaredOrder: ["x", "y"],
  };
  const recordType: IrType = { kind: "record", shapeId: shape.id };
  const point: IrLocal = { id: "p.0", name: "p", type: recordType, mutable: false };
  const pointRef = (): IrExpr => ({ kind: "varRef", localId: point.id, type: recordType, loc });
  const field = (name: "x" | "y"): IrExpr => ({
    kind: "recordGet",
    obj: pointRef(),
    shapeId: shape.id,
    field: name,
    type: F64,
    loc,
  });
  const body: IrStmt[] = [
    {
      kind: "varDecl",
      localId: point.id,
      init: {
        kind: "recordLit",
        fields: [
          { name: "x", value: num(x) },
          { name: "y", value: num(y) },
        ],
        type: recordType,
        loc,
      },
      loc,
    },
    writeLine(
      textOf({ kind: "bin", op: "+", left: field("x"), right: field("y"), type: F64, loc }),
    ),
  ];
  return module([mainFunction(body, [point])], [shape]);
}

/** Lower one toy program to an IR module. */
export function emitProgram(program: ToyProgram): IrModule {
  switch (program.kind) {
    case "printNumber":
      return printNumber(numeric(program.value));
    case "loopSum":
      return loopSum(program.count);
    case "printStrings":
      return printStrings(program.parts);
    case "printStruct":
      return printStruct(program.x, program.y);
  }
}

/** The four programs the example builds. */
export const PROGRAMS: readonly ToyProgram[] = [
  { name: "arithmetic", kind: "printNumber", value: { kind: "add", left: { kind: "number", value: 1 }, right: { kind: "multiply", left: { kind: "number", value: 2 }, right: { kind: "number", value: 3 } } } },
  { name: "loop", kind: "loopSum", count: 10 },
  { name: "strings", kind: "printStrings", parts: ["hello, ", "toy ", "language"] },
  { name: "struct", kind: "printStruct", x: 3, y: 4 },
];
