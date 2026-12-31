import { keyedHelperName } from "../stable-names.js";
import { identityPreservingWidening } from "../coercions/identity.js";
import { elementMayBeForeign, foreignElementThrow } from "../array-values.js";
import { countedFor, numLit, varRef } from "../../../ir/build.js";
import {
  BOOL,
  DYN,
  F64,
  arrayOf,
  typeEquals,
  typeKey,
  type IrExpr,
  type IrLocal,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../../ir/ir.js";
import type * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";

/** Copy into fresh storage after every argument has evaluated. Array
 * arguments retain their own element ABI; only copied values are widened.
 * Missing slots stay holes and present undefined stays present. A shape
 * entry is an array argument's element type, null for an element value, or
 * "dyn" for a checked-dynamic argument, which JS spreads when
 * IsConcatSpreadable accepts it (an array, or an object whose
 * @@isConcatSpreadable is true) and appends otherwise. */
export function arrayConcatHelper(
  lowerer: Lowerer,
  elem: IrType,
  shape: (IrType | null | "dyn")[],
  node: ts.CallExpression,
  loc: SrcLoc,
  receiverElem: IrType = elem,
): string {
  const key = `concat:${typeKey(elem)}:${typeKey(receiverElem)}:${shape.map((type) => (type === "dyn" ? "d" : type ? `a:${typeKey(type)}` : "e")).join(";")}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%arr.concat", key);
  const arrT = arrayOf(elem);
  const params = [
    { localId: "a.0", name: "a", type: arrayOf(receiverElem) },
    ...shape.map((type, i) => ({
      localId: `x.${i}`,
      name: `x${i}`,
      type: type === "dyn" ? DYN : type ? arrayOf(type) : elem,
    })),
  ];
  const locals: IrLocal[] = params.map((p) => ({
    id: p.localId,
    name: p.name,
    type: p.type,
    mutable: false,
  }));
  locals.push({ id: "out.0", name: "out", type: arrT, mutable: false });
  const out = varRef("out.0", arrT, loc);
  const length = (value: IrExpr): IrExpr => ({
    kind: "arrIntrinsic",
    method: "length",
    receiver: value,
    args: [],
    type: F64,
    loc,
  });
  const append = (source: IrExpr, sourceElem: IrType | null, site: ts.Node): IrStmt[] => {
    if (sourceElem === null || typeEquals(sourceElem, elem))
      return [
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: sourceElem ? "concatSpread" : "push",
            receiver: out,
            args: [source],
            type: F64,
            loc,
          },
          loc,
        },
      ];
    if (!identityPreservingWidening(lowerer, sourceElem, elem, true)) {
      lowerer.unsupported(
        "SC1090",
        site,
        "concat array elements requiring a structural copy (use a shared element type to preserve element identity)",
      );
    }
    const index = varRef("i.0", F64, loc);
    const offset = varRef("offset.0", F64, loc);
    const count = varRef("count.0", F64, loc);
    const destination: IrExpr = {
      kind: "bin",
      op: "+",
      left: offset,
      right: index,
      type: F64,
      loc,
    };
    const value = lowerer.coerceInto(
      site,
      { kind: "arrayGet", arr: source, index, type: sourceElem, loc },
      elem,
    );
    return [
      { kind: "varDecl", localId: "offset.0", init: length(out), loc },
      { kind: "varDecl", localId: "count.0", init: length(source), loc },
      // Storage is reserved first and the length is set after the copy, so
      // a source without holes is copied by appends and the result gets no
      // state bytes.
      {
        kind: "arraySetLength",
        arr: out,
        length: { kind: "bin", op: "+", left: offset, right: count, type: F64, loc },
        loc,
        reserve: true,
      },
      countedFor(loc, count, () => [
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: { kind: "arrayState", arr: source, index, type: F64, loc },
            right: numLit(1, loc),
            type: BOOL,
            loc,
          },
          then: [{ kind: "arraySet", arr: out, index: destination, value, loc }],
          else_: [
            {
              kind: "if",
              cond: {
                kind: "bin",
                op: "===",
                left: { kind: "arrayState", arr: source, index, type: F64, loc },
                right: numLit(2, loc),
                type: BOOL,
                loc,
              },
              then: [{ kind: "arraySetUndefined", arr: out, index: destination, loc }],
              else_: elementMayBeForeign(lowerer, sourceElem)
                ? [
                    {
                      // A foreign element takes the checked conversion's TypeError.
                      kind: "if",
                      cond: {
                        kind: "bin",
                        op: "===",
                        left: { kind: "arrayState", arr: source, index, type: F64, loc },
                        right: numLit(3, loc),
                        type: BOOL,
                        loc,
                      },
                      then: [
                        {
                          kind: "arraySet",
                          arr: out,
                          index: destination,
                          value: foreignElementThrow(lowerer, source, index, elem, loc),
                          loc,
                        },
                      ],
                      else_: null,
                      loc,
                    },
                  ]
                : null,
              loc,
            },
          ],
          loc,
        },
      ]),
      {
        kind: "arraySetLength",
        arr: out,
        length: { kind: "bin", op: "+", left: offset, right: count, type: F64, loc },
        loc,
      },
    ];
  };
  // A checked-dynamic argument: IsConcatSpreadable decides whether it
  // spreads — an array spreads unless @@isConcatSpreadable says otherwise,
  // and any other object spreads only when it says true, its length and
  // indexes then read the way a spread of an array-like reads them. Any
  // other value is appended as one element.
  const appendDyn = (source: IrExpr, site: ts.Node): IrStmt[] => [
    {
      kind: "if",
      cond: { kind: "libCall", fn: "dyn.concatSpreadable", args: [source], type: BOOL, loc },
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "concatSpread",
            receiver: out,
            args: [
              lowerer.coerceInto(
                site,
                { kind: "libCall", fn: "dyn.concatSpreadItems", args: [source], type: DYN, loc },
                arrT,
              ),
            ],
            type: F64,
            loc,
          },
          loc,
        },
      ],
      else_: [
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: out,
            args: [lowerer.coerceInto(site, source, elem)],
            type: F64,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
  ];
  const body: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "out.0",
      init: { kind: "arrayLit", elems: [], type: arrT, loc },
      loc,
    },
    ...append(varRef("a.0", arrayOf(receiverElem), loc), receiverElem, node.expression),
    ...shape.flatMap((type, i) =>
      type === "dyn"
        ? appendDyn(varRef(`x.${i}`, DYN, loc), node.arguments.nodes[i]!)
        : append(
            varRef(`x.${i}`, type ? arrayOf(type) : elem, loc),
            type,
            node.arguments.nodes[i]!,
          ),
    ),
    { kind: "return", value: out, loc },
  ];
  if (
    !typeEquals(receiverElem, elem) ||
    shape.some((type) => type !== null && type !== "dyn" && !typeEquals(type, elem))
  ) {
    for (const id of ["i.0", "offset.0", "count.0"])
      locals.push({ id, name: id, type: F64, mutable: true });
  }
  lowerer.arrHofHelpers.set(key, name);
  lowerer.liftedFns.push({ name, params, returnType: arrT, locals, body, loc });
  return name;
}
