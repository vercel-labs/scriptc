import { BOOL, DYN, F64, STRING, type IrExpr, type IrStmt, type SrcLoc } from "../../ir/ir.js";
import { boolLit, numLit, varRef } from "../../ir/build.js";
import { newFnCtx, type Lowerer } from "./lowerer.js";
import { lowerCheckedArrayFrom } from "./containers/array-construction.js";

/** Spread consumes the iterator protocol, including native class methods. */
export function checkedIterableSpread(
  lowerer: Lowerer,
  source: IrExpr,
  spelling: string,
  loc: SrcLoc,
): IrExpr {
  const name = "%spread.iterable";
  if (lowerer.liftedFnNamed(name) === undefined) {
    const context = newFnCtx(false, null, null, DYN);
    lowerer.fnStack.push(context);
    try {
      const params = [
        { localId: "source", name: "source", type: DYN },
        { localId: "spelling", name: "spelling", type: STRING },
      ];
      const sourceValue = varRef("source", DYN, loc);
      const text = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
      const nullishMessage = (value: string): IrExpr => ({
        kind: "strConcat",
        left: varRef("spelling", STRING, loc),
        right: text(` is not iterable (cannot read property ${value})`),
        type: STRING,
        loc,
      });
      const message: IrExpr = {
        kind: "ternary",
        cond: { kind: "dynTest", test: "null", value: sourceValue, type: BOOL, loc },
        then: nullishMessage("null"),
        else_: {
          kind: "ternary",
          cond: { kind: "dynTest", test: "undefined", value: sourceValue, type: BOOL, loc },
          then: nullishMessage("undefined"),
          else_: text("Spread syntax requires ...iterable[Symbol.iterator] to be a function"),
          type: STRING,
          loc,
        },
        type: STRING,
        loc,
      };
      const result = lowerCheckedArrayFrom(
        lowerer,
        sourceValue,
        loc,
        undefined,
        undefined,
        false,
        message,
      );
      const fastCopy = arrayCopyWhenIterationIsBuiltin(lowerer, sourceValue, loc);
      lowerer.liftedFns.push({
        name,
        params,
        returnType: DYN,
        locals: [
          ...params.map((param) => ({
            id: param.localId,
            name: param.name,
            type: param.type,
            mutable: false,
          })),
          ...context.locals,
        ],
        body: [...fastCopy, { kind: "return", value: result, loc }],
        loc,
      });
    } finally {
      lowerer.fnStack.pop();
    }
  }
  return {
    kind: "call",
    callee: name,
    args: [
      lowerer.coerceToExpected(source, DYN),
      { kind: "strLit", value: spelling, type: STRING, loc },
    ],
    type: DYN,
    loc,
  };
}

/** An array whose Symbol.iterator and iterator next are still the builtins
 * (scr_dyn_array_iter_fast, the test for-of uses) spreads by index: each
 * element as the array iterator's next() reads it, up to the live length,
 * with no iterator object and no next() dispatch. The test reads no member,
 * so a value it declines takes the protocol exactly as before. */
function arrayCopyWhenIterationIsBuiltin(lowerer: Lowerer, source: IrExpr, loc: SrcLoc): IrStmt[] {
  const out = lowerer.declareHiddenLocal("%spreadArray", DYN);
  const index = lowerer.declareHiddenLocal("%spreadIndex", F64);
  index.mutable = true;
  const done = lowerer.declareHiddenLocal("%spreadDone", BOOL);
  done.mutable = true;
  const element = lowerer.declareHiddenLocal("%spreadValue", DYN);
  const indexRef = (): IrExpr => varRef(index.id, F64, loc);
  const notDone = (): IrExpr => ({
    kind: "unary",
    op: "!",
    operand: varRef(done.id, BOOL, loc),
    type: BOOL,
    loc,
  });
  return [
    {
      kind: "if",
      cond: { kind: "libCall", fn: "dyn.arrayIterFast", args: [source], type: BOOL, loc },
      then: [
        {
          kind: "varDecl",
          localId: out.id,
          init: { kind: "dynArrLit", elems: [], type: DYN, loc },
          loc,
        },
        { kind: "varDecl", localId: index.id, init: numLit(0, loc), loc },
        { kind: "varDecl", localId: done.id, init: boolLit(false, loc), loc },
        {
          kind: "while",
          cond: notDone(),
          body: [
            {
              kind: "varDecl",
              localId: element.id,
              init: {
                kind: "libCall",
                fn: "dyn.arrayIterAt",
                args: [source, indexRef()],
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
              kind: "if",
              cond: notDone(),
              then: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "dynInvoke",
                    recv: varRef(out.id, DYN, loc),
                    method: "push",
                    calleeName: "spread",
                    args: [varRef(element.id, DYN, loc)],
                    type: DYN,
                    loc,
                  },
                  loc,
                },
                {
                  kind: "assign",
                  localId: index.id,
                  value: {
                    kind: "bin",
                    op: "+",
                    left: indexRef(),
                    right: numLit(1, loc),
                    type: F64,
                    loc,
                  },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        },
        { kind: "return", value: varRef(out.id, DYN, loc), loc },
      ],
      else_: null,
      loc,
    },
  ];
}
