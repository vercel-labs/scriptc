import { numLit, strLit, varRef } from "../../../ir/build.js";
import * as ts from "../../ts7/adapter.js";
import { type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import {
  coerceStringSearchValue,
  defaultAfterUndefined,
  lowerPositionArgument,
  lowerStaticallyUndefinedArgument,
  lowerStringSearchArgument,
  positionNumber,
} from "../optional-arguments.js";
import { lowerToNumberArguments } from "../lower-exprs.js";
import { checkedIterableSpread } from "../checked-iterable-spread.js";
import { lowerStringCodesValue } from "../lower-builtin-values.js";
import {
  BIGINT_BYTES_NAMES,
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  NULL_T,
  type SrcLoc,
  STRING,
  arrayOf,
  bytesOf,
  isUnitType,
  typeEquals,
} from "../../../ir/ir.js";

/** Whether the checker types a value as a BigInt typed array (or a union of
 * them). Their elements are BigInts, which ToNumber rejects, so the packed
 * number paths cannot read them. */
function isBigIntTypedArray(type: ts.Type): boolean {
  const arms = type.isUnionType() ? ts.constituentTypes(type) : [type];
  return (
    arms.length > 0 &&
    arms.every((arm) => {
      const symbol = arm.getSymbol();
      return symbol !== undefined && BIGINT_BYTES_NAMES.has(ts.symbolName(symbol));
    })
  );
}

/** Whether a lowered value is a literal, which reads the same wherever in a
 * call it is evaluated. A variable read is not one: a later argument may
 * assign the variable. */
function isLiteralValue(value: IrExpr): boolean {
  return (
    value.kind === "numLit" ||
    value.kind === "strLit" ||
    value.kind === "boolLit" ||
    value.kind === "unitLit"
  );
}

/** The number of raw segments a template spells, when that template is an
 * object literal whose `raw` member is an inline array literal. String.raw
 * converts a substitution only where a segment follows it, so this count
 * decides which ones convert at all; any other template reads its `raw`
 * length at run time (null). */
function literalRawSegments(tmpl: IrExpr): number | null {
  if (tmpl.kind !== "recordLit") return null;
  const rawField = tmpl.fields.find((f) => f.name === "raw");
  const raws = rawField?.value;
  if (!raws || raws.kind !== "arrayLit" || (raws.spreads?.length ?? 0) > 0) return null;
  return raws.elems.length;
}

/** `String.fromCharCode/fromCodePoint(...source)` over a BigInt typed array
 * or an untyped source spreads through the iterator protocol, as in Node: a
 * detached view throws the values iterator's TypeError before any element is
 * read, an overridden Symbol.iterator is honoured, and each element arrives
 * as an argument converted with ToNumber, which throws Node's TypeError for
 * a BigInt (an empty iterable contributes no argument). Sources proven to
 * hold numbers keep the packed path. */
function lowerIteratedCodesSpread(
  lowerer: Lowerer,
  node: ts.Expression,
  member: "fromCharCode" | "fromCodePoint",
  loc: SrcLoc,
): IrExpr {
  const source = lowerer.lowerExprExpecting(node, DYN);
  const spelling = ts.getTextOfNode(node);
  const called: IrExpr = {
    kind: "dynCall",
    callee: lowerStringCodesValue(lowerer, member, loc),
    calleeName: `String.${member}`,
    args: [checkedIterableSpread(lowerer, source, spelling, loc)],
    spreads: [{ arg: 0, what: spelling }],
    type: DYN,
    loc,
  };
  return { kind: "dynCheck", value: called, type: STRING, loc };
}

/** `String.fromCharCode/fromCodePoint(...codes)` on THE String global: every argument
 * lowers as a number and packs into ONE f64[] array-literal argument
 * (the path.join convention) — or ONE whole-array spread forwards the
 * array itself. String.raw has its own template path below.
 * Null for non-String receivers. */
export function lowerStringStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken) return null;
  const applied = lowerFromCharCodeApply(lowerer, call, access);
  if (applied) return applied;
  const member = lowerer.stdlibGlobalMember(access, "String");
  if (member !== "fromCharCode" && member !== "fromCodePoint" && member !== "raw") return null;
  const loc = locOf(call);
  // String.raw(template, ...substitutions): the template's `raw` member
  // is a string[] read off any record that carries one (the lib's
  // parameter type — an object literal or a TemplateStringsArray-shaped
  // record); each substitution the segment loop reaches stringifies through
  // the ToString path used by `String(x)` and `${x}` (numbers, booleans and
  // strings as their text, bigints through the bigint helper, records
  // through the record rules — Object.prototype.toString's constant, the
  // source a linked copy keeps, a null-prototype record's TypeError) and
  // packs into ONE string[] literal, the fromCharCode convention. A
  // substitution with no following segment is never converted, as in Node.
  // The runtime interleaves per the spec's loop, so the segments it reads
  // must be the ones the spec reads there: a template whose `raw` length is
  // known statically spells fresh literals no conversion can observe, and
  // any other template's segments are snapshotted in the spec's order.
  if (member === "raw") {
    if (
      call.arguments.nodes.length < 1 ||
      call.arguments.nodes.some((a) => ts.isSpreadElement(a))
    ) {
      lowerer.noLowering(
        `String.raw with ${call.arguments.nodes.length === 0 ? "no template" : "spread substitutions"}`,
        call,
      );
    }
    const tmplNode = call.arguments.nodes[0]!;
    const tmpl = lowerer.lowerExpr(tmplNode);
    const rawT = arrayOf(STRING);
    const tmplType = tmpl.type;
    const shape = tmplType.kind === "record" ? lowerer.shapes.get(tmplType.shapeId) : undefined;
    const rawField = shape?.fields.find((f) => f.name === "raw");
    if (tmplType.kind !== "record" || !rawField || !typeEquals(rawField.type, rawT)) {
      lowerer.noLowering(
        "String.raw over this template shape",
        tmplNode,
        "the template must carry a string[] `raw` member: String.raw({ raw: [...] }, ...subs)",
      );
    }
    // Node evaluates every call argument left to right before String.raw
    // reads `template.raw`, so the template and each substitution land in a
    // hidden local in source order first. A substitution that mutates the
    // held template's `raw` member is then observed; reassigning the template
    // variable itself is not, since the held local keeps the original object.
    const stmts: IrStmt[] = [];
    const hold = (value: IrExpr, always = false): IrExpr => {
      if (!always && isLiteralValue(value)) return value;
      const local = lowerer.declareHiddenLocal("%stringRawArg", value.type);
      stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
      return varRef(local.id, value.type, value.loc);
    };
    const heldTmpl = hold(tmpl, true);
    // A fresh recordGet per use: the IR is a tree, and the segments are read
    // more than once below.
    const rawRef = (): IrExpr => ({
      kind: "recordGet",
      obj: heldTmpl,
      shapeId: tmplType.shapeId,
      field: "raw",
      type: rawT,
      loc,
    });
    // The segment loop converts a substitution only where a segment follows
    // it, so `raw.length - 1` substitutions are the most it can reach and the
    // rest are never converted: String.raw({ raw: ["x"] }, Object.groupBy([1],
    // () => "k")) is "x" in Node, which returns after the last segment without
    // running the groupBy record's ToString — the one that throws for a
    // null-prototype record. A template literal spells its raw array here, so
    // that count is known and the arguments beyond it stay held, unconverted
    // values; any other template reads it at run time.
    const literalSegments = literalRawSegments(tmpl);
    const converts = (index: number): boolean =>
      literalSegments === null || index < literalSegments - 1;
    // Arguments, in source order. A unit-typed substitution keeps its own
    // sequencing (an assignment or a call inside the expression still runs),
    // but it is held as the text it spells, since a hidden local cannot carry
    // a bare unit type. Nothing is converted here: ToString runs in the
    // segment loop below, where a source toString hook may still observe it.
    const subs = call.arguments.nodes.slice(1).map((a, index) => {
      const v = lowerer.lowerExpr(a);
      const unit = isUnitType(v.type);
      const kind = v.type.kind;
      if (
        converts(index) &&
        !unit &&
        kind !== "string" &&
        kind !== "bigint" &&
        kind !== "f64" &&
        kind !== "bool" &&
        kind !== "record"
      ) {
        lowerer.noLowering(
          `String.raw substitutions of type '${lowerer.fmt(v.type)}'`,
          a,
          "numbers, strings, booleans, bigints, and records stringify statically",
        );
      }
      return { node: a, unit, held: unit ? hold(lowerer.ensureString(v, a)) : hold(v) };
    });
    // Every substitution goes through the ToString path `String(x)` and
    // `${x}` take, over the value it was held as. A string passes through; a
    // record answers Object.prototype.toString ("[object Object]"), the
    // conversion of the source a linked copy keeps, or a null-prototype
    // record's TypeError. A shape that path cannot convert (a tuple, a record
    // carrying its own `toString`) is refused there instead of spelling
    // "[object Object]" over a value Node prints differently.
    const convert = (sub: (typeof subs)[number]): IrExpr =>
      sub.unit ? sub.held : lowerer.ensureString(sub.held, sub.node);
    let segmentsArg: IrExpr;
    let packedSubs: IrExpr;
    if (literalSegments !== null) {
      // The template spells its raw segments as fresh string literals, which
      // no conversion can reach, so the runtime may read them at the call.
      segmentsArg = rawRef();
      packedSubs = {
        kind: "arrayLit",
        elems: subs.filter((_, index) => converts(index)).map(convert),
        type: rawT,
        loc,
      };
    } else {
      // Node hoists the segment count before its loop (LengthOfArrayLike of
      // `raw`, read once) and runs the loop as `Get(raw, i)`, then
      // `ToString(substitutions[i])`: a conversion that rewrites a raw segment
      // is observed only by the segments read after it. The conversions below
      // all run before the runtime call reads any segment, so the segments
      // are SNAPSHOTTED in that same order — each one read into `segs` between
      // the conversions, and the segments past the last conversion, which the
      // spec reads after every conversion, taken in one snapshot at the end.
      // Node reads `template.raw` ONCE (Get(cooked, "raw"), held as
      // `literals`) and keeps that array: a conversion that replaces the
      // member with another array, or appends to it, changes neither the
      // segments read after it nor the loop's held segment count.
      const literals = lowerer.declareHiddenLocal("%stringRawLiterals", rawT);
      stmts.push({ kind: "varDecl", localId: literals.id, init: rawRef(), loc });
      const literalsRef = (): IrExpr => varRef(literals.id, rawT, loc);
      const segments = lowerer.declareHiddenLocal("%stringRawSegments", F64);
      stmts.push({
        kind: "varDecl",
        localId: segments.id,
        init: {
          kind: "arrIntrinsic",
          method: "length",
          receiver: literalsRef(),
          args: [],
          type: F64,
          loc,
        },
        loc,
      });
      const segCount = (): IrExpr => varRef(segments.id, F64, loc);
      const segs = lowerer.declareHiddenLocal("%stringRawSegs", rawT);
      stmts.push({
        kind: "varDecl",
        localId: segs.id,
        init: { kind: "arrayLit", elems: [], type: rawT, loc },
        loc,
      });
      const segsRef = (): IrExpr => varRef(segs.id, rawT, loc);
      const pushSegs = (value: IrExpr): IrStmt => ({
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "push",
          receiver: segsRef(),
          args: [value],
          type: F64,
          loc,
        },
        loc,
      });
      // `raw.length > count`: the segment loop's bound holds at least
      // `count + 1` segments, so the substitution at `count` has a segment
      // after it.
      const beyond = (count: number): IrExpr => ({
        kind: "bin",
        op: ">",
        left: segCount(),
        right: numLit(count, loc),
        type: BOOL,
        loc,
      });
      // Segment `index`, read where the held count still reaches it, then the
      // ToString of the substitution that follows it.
      const readSegment = (index: number): IrStmt => ({
        kind: "if",
        cond: beyond(index),
        then: [
          pushSegs({
            kind: "arrayGet",
            arr: literalsRef(),
            index: numLit(index, loc),
            type: STRING,
            loc,
          }),
        ],
        else_: null,
        loc,
      });
      const convs: IrExpr[] = [];
      subs.forEach((sub, index) => {
        stmts.push(readSegment(index));
        const conv = lowerer.declareHiddenLocal("%stringRawSub", STRING);
        stmts.push({
          kind: "varDecl",
          localId: conv.id,
          init: {
            kind: "ternary",
            cond: beyond(index + 1),
            then: convert(sub),
            else_: strLit("", loc),
            type: STRING,
            loc,
          },
          loc,
        });
        convs.push(varRef(conv.id, STRING, loc));
      });
      // The segments from the last conversion on: one snapshot taken after
      // every conversion, minus the head this lowering already read and minus
      // anything a conversion appended past the held count, which the spec's
      // loop bound never reaches.
      const tail = lowerer.declareHiddenLocal("%stringRawTail", rawT);
      stmts.push({
        kind: "varDecl",
        localId: tail.id,
        init: { kind: "arrayLit", elems: [], type: rawT, loc },
        loc,
      });
      const tailRef = (): IrExpr => varRef(tail.id, rawT, loc);
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "pushSpread",
          receiver: tailRef(),
          args: [literalsRef()],
          type: F64,
          loc,
        },
        loc,
      });
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "splice",
          receiver: tailRef(),
          args: [numLit(0, loc), numLit(subs.length, loc)],
          type: rawT,
          loc,
        },
        loc,
      });
      stmts.push({
        kind: "if",
        cond: beyond(subs.length),
        then: [
          {
            kind: "exprStmt",
            expr: {
              kind: "arrIntrinsic",
              method: "splice",
              receiver: tailRef(),
              args: [
                {
                  kind: "bin",
                  op: "-",
                  left: segCount(),
                  right: numLit(subs.length, loc),
                  type: F64,
                  loc,
                },
              ],
              type: rawT,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      });
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "pushSpread",
          receiver: segsRef(),
          args: [tailRef()],
          type: F64,
          loc,
        },
        loc,
      });
      segmentsArg = segsRef();
      packedSubs = { kind: "arrayLit", elems: convs, type: rawT, loc };
    }
    const result: IrExpr = {
      kind: "libCall",
      fn: "string.raw",
      args: [segmentsArg, packedSubs],
      type: STRING,
      loc,
    };
    return { kind: "seqExpr", stmts, result, type: STRING, loc };
  }
  const spread = call.arguments.nodes.find(ts.isSpreadElement);
  if (spread) {
    if (call.arguments.nodes.length !== 1) {
      lowerer.noLowering(
        `String.${member} with a mixed spread call`,
        call,
        `spread a whole array (String.${member}(...codes)) or pass plain arguments`,
      );
    }
    // A typed-array/Buffer spread (String.fromCharCode(...data.slice(4, 8))
    // — the magic-number ASCII probe) passes the bytes value through; the
    // runtime reads its elements like the packed-array form.
    const spreadCheckerT = lowerer.typeOf(spread.expression);
    const spreadUntyped = (spreadCheckerT.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    const spreadT = spreadUntyped ? DYN : lowerer.mapTypeOf(spreadCheckerT);
    // An untyped source may hold anything at run time (a BigInt typed array
    // among them), so it iterates and converts each element like Node; a
    // checked number[] cast would read a typed array's elements as numbers.
    if (spreadT?.kind === "dyn" || isBigIntTypedArray(spreadCheckerT))
      return lowerIteratedCodesSpread(lowerer, spread.expression, member, loc);
    if (spreadT?.kind === "bytes") {
      const packed = lowerer.lowerExpr(spread.expression);
      if (packed.type.kind !== "bytes")
        lowerer.badType(spread.expression, lowerer.typeOf(spread.expression));
      return { kind: "libCall", fn: `string.${member}`, args: [packed], type: STRING, loc };
    }
    const packed = lowerer.lowerExprExpecting(spread.expression, arrayOf(F64));
    return { kind: "libCall", fn: `string.${member}`, args: [packed], type: STRING, loc };
  }
  // Each code converts with ToNumber after every argument is evaluated: a
  // missing value is NaN (code unit 0 for fromCharCode, a RangeError for
  // fromCodePoint), exactly Node.
  const { stmts, values: elems } = lowerToNumberArguments(lowerer, call.arguments.nodes);
  const packed: IrExpr = { kind: "arrayLit", elems, type: arrayOf(F64), loc };
  const result: IrExpr = {
    kind: "libCall",
    fn: `string.${member}`,
    args: [packed],
    type: STRING,
    loc,
  };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: STRING, loc };
}

/** `String.fromCharCode.apply(thisArg, codes)`, the btoa chunking idiom
 * (`String.fromCharCode.apply(null, bytes.subarray(i, j))`): the receiver
 * is ignored, and a typed array or number array forwards to the packed
 * fromCharCode like a spread. An untyped list reads a Uint8Array the same
 * way at run time; any other value keeps Function.prototype.apply's
 * generic array-like call. Null for every other call. */
function lowerFromCharCodeApply(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.name.text !== "apply" || access.questionDotToken) return null;
  const target = access.expression;
  if (
    !ts.isPropertyAccessExpression(target) ||
    lowerer.stdlibGlobalMember(target, "String") !== "fromCharCode"
  ) {
    return null;
  }
  if (call.arguments.nodes.length !== 2 || call.arguments.nodes.some(ts.isSpreadElement))
    return null;
  const listNode = call.arguments.nodes[1]!;
  const checkerT = lowerer.typeOf(listNode);
  const untyped = (checkerT.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
  const listT = untyped ? DYN : lowerer.mapTypeOf(checkerT);
  const bigIntCodes = !untyped && isBigIntTypedArray(checkerT);
  if (
    !bigIntCodes &&
    (listT === null ||
      (listT.kind !== "bytes" && listT.kind !== "dyn" && !typeEquals(listT, arrayOf(F64))))
  ) {
    return null;
  }
  const loc = locOf(call);
  const thisArg = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, DYN);
  const stmts: IrStmt[] = [{ kind: "exprStmt", expr: thisArg, loc: thisArg.loc }];
  // Function.prototype.apply's generic array-like call: CreateListFromArrayLike
  // checks the native argument limit against the list's length, then reads
  // each element as a JS value for the callee's ToNumber.
  const genericApply = (list: IrExpr): IrExpr => ({
    kind: "dynCheck",
    value: {
      kind: "dynInvoke",
      recv: lowerer.lowerExprExpecting(target, DYN),
      method: "apply",
      calleeName: "String.fromCharCode.apply",
      args: [
        {
          kind: "dynFrom",
          value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
          type: DYN,
          loc,
        },
        list,
      ],
      type: DYN,
      loc,
    },
    type: STRING,
    loc,
  });
  // A BigInt typed array's elements are BigInts, which no packed path reads:
  // the list takes the generic call, whose argument-limit check precedes the
  // first element's ToNumber TypeError.
  if (bigIntCodes) {
    const result = genericApply(lowerer.lowerExprExpecting(listNode, DYN));
    return { kind: "seqExpr", stmts, result, type: STRING, loc };
  }
  if (listT!.kind !== "dyn") {
    const list = lowerer.lowerExprExpecting(listNode, listT!);
    const result: IrExpr = {
      kind: "libCall",
      fn: "string.fromCharCode",
      args: [list],
      type: STRING,
      loc,
    };
    return { kind: "seqExpr", stmts, result, type: STRING, loc };
  }
  const listLocal = lowerer.declareHiddenLocal("%charCodes", DYN);
  stmts.push({
    kind: "varDecl",
    localId: listLocal.id,
    init: lowerer.lowerExprExpecting(listNode, DYN),
    loc,
  });
  const list = (): IrExpr => ({ kind: "varRef", localId: listLocal.id, type: DYN, loc });
  const bytes = bytesOf("u8");
  const generic = genericApply(list());
  const result: IrExpr = {
    kind: "ternary",
    cond: { kind: "dynTest", test: "bytes", bytesElem: "u8", value: list(), type: BOOL, loc },
    then: {
      kind: "libCall",
      fn: "string.fromCharCode",
      args: [{ kind: "dynCheck", value: list(), type: bytes, loc }],
      type: STRING,
      loc,
    },
    else_: generic,
    type: STRING,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: STRING, loc };
}

/** `s.lastIndexOf(searchValue?, position?)` on string receivers, using UTF-16
 * indices. An omitted search value searches for "undefined". Omitted or undefined positions clamp to the string's end;
 * MAX_SAFE_INTEGER has the same effect for every representable string.
 * Null for non-string receivers and other members. */
export function lowerStringLastIndexOfCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (access.name.text !== "lastIndexOf") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "string") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const loc = locOf(call);
  if (call.arguments.nodes.length > 2 || call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "lastIndexOf with this argument shape",
      call,
      "pass no arguments, or a search value with an optional numeric position",
    );
  }
  const receiver = lowerer.lowerExprExpecting(access.expression, STRING);
  const positionNode = call.arguments.nodes[1];
  if (!positionNode) return stringLastIndexOf(lowerer, call, receiver);
  // Node evaluates the receiver and BOTH raw arguments left to right before
  // it converts the search value (whose ToString throws for a Symbol) and
  // the position. Snapshot each value that is not a literal in a temporary,
  // in source order: an effectful argument still runs when the search
  // conversion throws, and a variable read keeps the value it had before a
  // later argument assigned it.
  const needleNode = call.arguments.nodes[0]!;
  const stmts: IrStmt[] = [];
  const hold = (value: IrExpr): IrExpr => {
    if (isLiteralValue(value)) return value;
    const local = lowerer.declareHiddenLocal("%stringSearchArg", value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
    return varRef(local.id, value.type, value.loc);
  };
  const heldReceiver = hold(receiver);
  // A statically undefined or void search value is ToString(undefined); a
  // void position (a call that returns nothing) runs for its effects and
  // then reads as the omitted position.
  const undefinedNeedle = lowerStaticallyUndefinedArgument(lowerer, needleNode);
  const heldNeedle = hold(
    undefinedNeedle
      ? defaultAfterUndefined(undefinedNeedle, strLit("undefined", loc))
      : lowerer.lowerExpr(needleNode),
  );
  const maxPosition = (): IrExpr => numLit(Number.MAX_SAFE_INTEGER, loc);
  const heldPosition = hold(lowerPositionArgument(lowerer, positionNode, maxPosition()));
  const result: IrExpr = {
    kind: "libCall",
    fn: "string.lastIndexOfFrom",
    args: [
      heldReceiver,
      coerceStringSearchValue(lowerer, heldNeedle, needleNode, loc),
      positionNumber(lowerer, heldPosition, maxPosition(), positionNode, "string position"),
    ],
    type: F64,
    loc,
  };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: F64, loc };
}

/** `s.lastIndexOf(searchValue?)` where the checker types `s` as `any` and
 * its value already lowered to a string (a JavaScript function compiled
 * for a string argument): the same search, the search value converted
 * with ToString. Null for other members and for a call with a position,
 * whose conversion from an untyped value the typed form does not make. */
export function lowerUntypedStringLastIndexOfCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver: IrExpr,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (access.name.text !== "lastIndexOf" || receiver.type.kind !== "string") return null;
  if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement)) return null;
  return stringLastIndexOf(lowerer, call, receiver);
}

function stringLastIndexOf(lowerer: Lowerer, call: ts.CallExpression, receiver: IrExpr): IrExpr {
  const loc = locOf(call);
  const needle = lowerStringSearchArgument(lowerer, call.arguments.nodes[0], loc);
  return { kind: "libCall", fn: "string.lastIndexOf", args: [receiver, needle], type: F64, loc };
}
