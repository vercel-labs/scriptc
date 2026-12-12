import { keyedHelperName } from "../stable-names.js";
import { identityPreservingWidening } from "../coercions/identity.js";
import { elementMayBeForeign, foreignElementThrow } from "../array-values.js";
import { countedFor, numLit, varRef } from "../../../ir/build.js";
import {
  BOOL,
  DYN,
  F64,
  UNDEFINED_T,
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

/** A tuple a concat call spreads: JavaScript's IsArray answers true for the
 * tuple's positional record, so its positions spread one level like an
 * array's when the call runs. The fields are read inside the helper, after
 * every argument has evaluated. */
export interface ConcatTuple {
  type: IrType;
  shapeId: string;
  fields: readonly { name: string; type: IrType }[];
  /** The value's own type when the tuple may be absent: the helper takes
   * this union, spreads the record arm when it is present and appends
   * undefined when it is not. */
  unionType?: IrType & { kind: "union" };
}

/** One argument's kind: an array argument's element type, null for an
 * element value, "dyn" for a checked-dynamic value, or a tuple whose
 * positions spread. */
export type ConcatShapeEntry = IrType | null | "dyn" | { tuple: ConcatTuple };

function tupleEntry(entry: ConcatShapeEntry): entry is { tuple: ConcatTuple } {
  return typeof entry === "object" && entry !== null && "tuple" in entry;
}

/** Copy into fresh storage after every argument has evaluated. Array
 * arguments retain their own element ABI; only copied values are widened.
 * Missing slots stay holes and present undefined stays present. A shape
 * entry is an array argument's element type, null for an element value, or
 * "dyn" for a checked-dynamic argument, which JS spreads when it is an
 * array at run time (IsConcatSpreadable) and appends otherwise. A tuple
 * receiver and a tuple argument contribute their fields at that same
 * point. */
export function arrayConcatHelper(
  lowerer: Lowerer,
  elem: IrType,
  shape: ConcatShapeEntry[],
  node: ts.CallExpression,
  loc: SrcLoc,
  receiverElem: IrType = elem,
  tupleReceiver?: ConcatTuple,
): string {
  const entryKey = (entry: ConcatShapeEntry): string =>
    entry === "dyn"
      ? "d"
      : entry === null
        ? "e"
        : tupleEntry(entry)
          ? `t:${typeKey(entry.tuple.type)}${entry.tuple.unionType === undefined ? "" : `u:${typeKey(entry.tuple.unionType)}`}`
          : `a:${typeKey(entry)}`;
  const key = `concat:${typeKey(elem)}:${typeKey(receiverElem)}:${shape.map(entryKey).join(";")}${tupleReceiver === undefined ? "" : `:tuple:${typeKey(tupleReceiver.type)}`}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, "%arr.concat", key);
  const arrT = arrayOf(elem);
  const params = [
    { localId: "a.0", name: "a", type: tupleReceiver?.type ?? arrayOf(receiverElem) },
    ...shape.map((entry, i) => ({
      localId: `x.${i}`,
      name: `x${i}`,
      type:
        entry === "dyn"
          ? DYN
          : entry === null
            ? elem
            : tupleEntry(entry)
              ? (entry.tuple.unionType ?? entry.tuple.type)
              : arrayOf(entry),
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
  // A checked-dynamic argument: an array spreads its elements, converted
  // to the element type; any other value is appended as one element.
  const appendDyn = (source: IrExpr, site: ts.Node): IrStmt[] => [
    {
      kind: "if",
      cond: { kind: "dynTest", test: "array", value: source, type: BOOL, loc },
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "concatSpread",
            receiver: out,
            args: [lowerer.coerceInto(site, source, arrT)],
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
  const appendTupleFields = (source: IrExpr, tuple: ConcatTuple, site: ts.Node): IrStmt[] => {
    const push = (value: IrExpr): IrStmt => ({
      kind: "exprStmt",
      expr: {
        kind: "arrIntrinsic",
        method: "push",
        receiver: out,
        args: [value],
        type: F64,
        loc,
      },
      loc,
    });
    const spread = (record: IrExpr): IrStmt[] =>
      tuple.fields.map((field) => {
        if (
          !typeEquals(field.type, elem) &&
          !identityPreservingWidening(lowerer, field.type, elem, true)
        )
          lowerer.unsupported(
            "SC1090",
            site,
            "concat tuple elements requiring a structural copy (use a shared element type to preserve element identity)",
          );
        return push(
          lowerer.coerceInto(
            site,
            {
              kind: "recordGet",
              obj: record,
              shapeId: tuple.shapeId,
              field: field.name,
              type: field.type,
              loc,
            },
            elem,
          ),
        );
      });
    const unionType = tuple.unionType;
    if (unionType === undefined) return spread(source);
    const tag = lowerer.armTag(unionType.unionId, tuple.type);
    return [
      {
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: unionType.unionId,
          tag,
          negated: false,
          value: source,
          type: BOOL,
          loc,
        },
        then: spread({
          kind: "unionNarrow",
          unionId: unionType.unionId,
          tag,
          value: source,
          type: tuple.type,
          loc,
        }),
        else_: [
          push(
            lowerer.coerceInto(
              site,
              { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
              elem,
            ),
          ),
        ],
        loc,
      },
    ];
  };
  const body: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "out.0",
      init: { kind: "arrayLit", elems: [], type: arrT, loc },
      loc,
    },
    ...(tupleReceiver === undefined
      ? append(varRef("a.0", arrayOf(receiverElem), loc), receiverElem, node.expression)
      : appendTupleFields(varRef("a.0", tupleReceiver.type, loc), tupleReceiver, node.expression)),
    ...shape.flatMap((entry, i) =>
      entry === "dyn"
        ? appendDyn(varRef(`x.${i}`, DYN, loc), node.arguments.nodes[i]!)
        : tupleEntry(entry)
          ? appendTupleFields(
              varRef(`x.${i}`, entry.tuple.unionType ?? entry.tuple.type, loc),
              entry.tuple,
              node.arguments.nodes[i]!,
            )
          : append(
              varRef(`x.${i}`, entry === null ? elem : arrayOf(entry), loc),
              entry,
              node.arguments.nodes[i]!,
            ),
    ),
    { kind: "return", value: out, loc },
  ];
  if (
    !typeEquals(receiverElem, elem) ||
    shape.some(
      (entry) =>
        !tupleEntry(entry) && entry !== null && entry !== "dyn" && !typeEquals(entry, elem),
    )
  ) {
    for (const id of ["i.0", "offset.0", "count.0"])
      locals.push({ id, name: id, type: F64, mutable: true });
  }
  lowerer.arrHofHelpers.set(key, name);
  lowerer.liftedFns.push({ name, params, returnType: arrT, locals, body, loc });
  return name;
}
