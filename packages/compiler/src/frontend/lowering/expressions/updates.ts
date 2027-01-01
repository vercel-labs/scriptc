/* Increment, decrement and prefix unary operators, and compound field updates. */
import { staticPrivateUpdateTarget } from "../private-statics.js";
import { lowerCompoundValueToTarget, numericTypeStaysNumber } from "./binary.js";
import {
  indexedUnionArms,
  lowerIndexedUnionNumberRead,
  lowerIndexedUnionWrite,
} from "../indexed-unions.js";
import * as ts from "../../ts7/adapter.js";
import {
  lowerOptionalIndex,
  splitUndefinedIndex,
  undefinedTypedArrayKeyFence,
} from "../undefined-index.js";
import { isStrictCode } from "../strict-mode.js";
import { isPrivateWriteReceiver } from "../private-brands.js";
import { prototypeViewable, receiverPrototypeView } from "../class-prototypes.js";
import { classPropertiesHelper } from "../class-dynamic-dispatch.js";
import {
  dictionaryWriteSite,
  knownDictionaryWrite,
  lowerKnownDictionaryWriteValue,
} from "../dict-writes.js";
import { runtimeRooted } from "../class-descriptors.js";
import type { Lowerer } from "../lowerer.js";
import {
  type FieldTarget,
  bigintCompoundValue,
  compoundUnsupported,
  concatOperand,
  deferredSlotOr,
  dynCompoundValue,
  lowerOptionalBigint,
  lowerOptionalNumber,
  lowerOperatorNumber,
  operatorUnsupported,
  runtimeOptionalStorageOperand,
  symbolFieldTarget,
} from "../lower-exprs.js";
import {
  BIGINT_T,
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  type IrType,
  isUnitType,
  STRING,
  type SrcLoc,
  typeEquals,
  UNDEFINED_T,
  VOID,
} from "../../../ir/ir.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { callableBox, isCallableTableValue } from "../callable-properties.js";
import { refuseShadowedImplicitReader } from "../handle-properties.js";
import { classToNumberConversion } from "../class-to-primitive.js";
import { lowerPrimitiveUnionNumber } from "../lower-calls.js";
import { boolLit, dynUndefinedExpr, nodeThrowExpr, numLit, varRef } from "../../../ir/build.js";
import { isSloppyAt } from "../frozen-records.js";
import { classFieldTarget } from "./property-access.js";
import { fenceNodeModuleMutation } from "../lower-node-module.js";
import { fenceCopiedKeyedWrite } from "./asserted-receiver.js";
import {
  findStaticOn,
  staticAccessorFieldTarget,
  staticAccessorWriteValue,
  staticFieldWriteTarget,
} from "../lower-classes.js";
import { checkRefusedMemberUse } from "../class-member-refusals.js";
import { staticFieldReadValue, staticOwnUpdateTarget } from "../static-own-properties.js";
import { fenceReadonlyExpandoWrite } from "../lower-expando.js";
import { nsWritableTarget } from "../lower-namespaces.js";
import { arrayNumberRead, arrayValueRead, arrayValueStore } from "../array-values.js";
import { isSafeToRepeat } from "./evaluation-safety.js";
import { errorPropertyWrite } from "../error-methods.js";
import type { CompoundOp } from "../surfaces.js";
import { tryLowerExpression } from "./try-lower-expression.js";
import { hasRuntimeStatics, runtimeStaticDefines } from "../class-runtime-statics.js";
import { declareContextLocal } from "../function-context.js";
import {
  elementAccessorFieldTarget,
  keyedFieldTarget,
  keyedFieldWrite,
  saveKeyedFieldKey,
} from "./keyed-field-targets.js";

/** Read-modify-write updates read the member first: an unassigned
 * deferred-init receiver throws Node's member-read TypeError. */
function checkDeferredMemberReceiver(
  lowerer: Lowerer,
  target: FieldTarget,
  access: ts.Expression,
): void {
  if (
    target.container !== "class" ||
    !ts.isPropertyAccessExpression(access) ||
    target.obj.type.kind !== "object" ||
    lowerer.deferredFieldSlot(target.obj) === null
  )
    return;
  target.obj =
    lowerer.runtimeOptionalPropertyReceiver(
      access.expression,
      target.obj,
      target.obj.type,
      target.field,
    ) ?? target.obj;
}

/** Whether evaluating `expr` cannot store anything or run other code:
 * reads, arithmetic, tests and checked extractions (which at most throw). */
function writeFree(expr: IrExpr): boolean {
  switch (expr.kind) {
    case "numLit":
    case "strLit":
    case "boolLit":
    case "unitLit":
    case "varRef":
      return true;
    case "fieldGet":
    case "recordGet":
      return writeFree(expr.obj);
    case "bin":
    case "logical":
      return writeFree(expr.left) && writeFree(expr.right);
    case "unary":
    case "toBool":
      return writeFree(expr.operand);
    case "ternary":
      return writeFree(expr.cond) && writeFree(expr.then) && writeFree(expr.else_);
    case "unionIsTag":
    case "unionNarrow":
    case "unionWrap":
      return writeFree(expr.value);
    case "libCall":
      return expr.fn === "error.nodeThrow";
    default:
      return false;
  }
}

/** A union unary `+`/`-` converts with the runtime's ToNumber: one with an
 * arm other than numbers and units (`string | undefined`). Number and unit
 * unions keep their native lowering. */
function coercedUnion(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind !== "union" || !lowerer.dynConvertible(type)) return false;
  const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
  return arms.some((arm) => arm.kind !== "f64" && !isUnitType(arm));
}

/** ToNumber of a Date: its time value (valueOf, the number hint). */
function dateTimeValue(date: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "date.valueOf", args: [date], type: F64, loc };
}

/** ToNumber of a boolean: 1 for true, 0 for false. */
function booleanToNumber(value: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "ternary",
    cond: value,
    then: { kind: "numLit", value: 1, type: F64, loc },
    else_: { kind: "numLit", value: 0, type: F64, loc },
    type: F64,
    loc,
  };
}

/** A JavaScript unary operand that is not the number the operator needs
 * (`-"6"`, `+null`, `~aString`): ToNumber runs on the operand through the
 * checked-dynamic conversion, so the runtime applies the language's
 * ToPrimitive/valueOf order and throws Node's TypeError for a Symbol. Null
 * for a typed source — a typed non-number operand is a source error — and
 * for a BigInt, whose operators are the BigInt ones. */
function jsUnaryNumber(
  lowerer: Lowerer,
  expr: ts.PrefixUnaryExpression,
  raw: IrExpr,
): IrExpr | null {
  if (raw.type.kind === "bigint" || !isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  return {
    kind: "libCall",
    fn: "dyn.toNumberCoerce",
    args: [lowerer.coerceToExpected(raw, DYN)],
    type: F64,
    loc: locOf(expr),
  };
}

/** Unary minus of a JavaScript operand that can convert to a BigInt
 * (`-new Box()` with a coercion hook returning one): ToNumeric, then the
 * negation of that number or BigInt. */
function jsUnaryNegate(lowerer: Lowerer, expr: ts.PrefixUnaryExpression, raw: IrExpr): IrExpr {
  return {
    kind: "libCall",
    fn: "dyn.negate",
    args: [lowerer.coerceToExpected(raw, DYN)],
    type: DYN,
    loc: locOf(expr),
  };
}

/** Whether `expr`'s own value is never consumed: it is the whole of an
 * expression statement (through parentheses), where the boolean a `!`
 * computes is thrown away. */
function discardedNegation(expr: ts.PrefixUnaryExpression): boolean {
  let outer: ts.Node = expr;
  while (outer.parent !== undefined && ts.isParenthesizedExpression(outer.parent))
    outer = outer.parent;
  return outer.parent !== undefined && ts.isExpressionStatement(outer.parent);
}

export function lowerPrefixUnary(lowerer: Lowerer, expr: ts.PrefixUnaryExpression): IrExpr {
  const loc = locOf(expr);
  // Unary plus and minus convert with ToNumber, whose number hint reads the
  // Date's valueOf; a program that replaces it needs the dynamic path.
  const dateNumber = (value: IrExpr): IrExpr => {
    refuseShadowedImplicitReader(lowerer, expr.operand, value.type, "valueOf", "number conversion");
    return dateTimeValue(value, loc);
  };
  switch (expr.operator) {
    case ts.SyntaxKind.MinusToken: {
      const raw = lowerer.lowerExpr(expr.operand);

      if (raw.type.kind === "bigint") {
        return { kind: "libCall", fn: "bigint.neg", args: [raw], type: BIGINT_T, loc };
      }
      // Unary minus is ToNumeric: a JavaScript operand whose coercion hook
      // can answer a BigInt keeps the BigInt negation. A Date keeps its
      // valueOf lowering below.
      if (
        isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
        raw.type.kind !== "bool" &&
        raw.type.kind !== "date" &&
        !numericTypeStaysNumber(lowerer, raw.type)
      )
        return jsUnaryNegate(lowerer, expr, raw);
      // Match the checked numeric boundary used by JS binary arithmetic.
      // A union of primitives (`-match[1]` over `string | undefined`)
      // converts through the shared ToNumber helper, not the dynamic
      // conversion, when every arm is a scalar.
      const scalarUnion =
        raw.type.kind === "union"
          ? lowerPrimitiveUnionNumber(lowerer, raw, expr.operand, loc)
          : null;
      const operand =
        raw.type.kind === "bool"
          ? booleanToNumber(raw, loc)
          : raw.type.kind === "date"
            ? dateNumber(raw)
            : scalarUnion !== null
              ? scalarUnion
              : coercedUnion(lowerer, raw.type)
                ? ({
                    kind: "libCall",
                    fn: "dyn.toNumberCoerce",
                    args: [{ kind: "dynFrom", value: raw, type: DYN, loc }],
                    type: F64,
                    loc,
                  } satisfies IrExpr)
                : lowerOperatorNumber(lowerer, raw, loc, expr.operand);
      if (operand.type.kind !== "f64") {
        const js = jsUnaryNumber(lowerer, expr, raw);
        if (js) return { kind: "unary", op: "-", operand: js, type: F64, loc };
        operatorUnsupported(lowerer, expr, "-", [raw.type]);
      }
      if (operand.kind === "numLit") return { ...operand, value: -operand.value, loc };
      return { kind: "unary", op: "-", operand, type: F64, loc };
    }
    case ts.SyntaxKind.PlusToken: {
      const raw = lowerer.lowerExpr(expr.operand);
      if (raw.type.kind === "dyn") {
        return { kind: "libCall", fn: "dyn.toNumberCoerce", args: [raw], type: F64, loc };
      }
      // `+sym`: ToNumber of a Symbol throws "Cannot convert a Symbol value
      // to a number", which the runtime's checked conversion raises. Only a
      // JavaScript source reaches this, since the checker's own operator
      // error still fences the TypeScript form.
      if (raw.type.kind === "symbol") {
        const boxed: IrExpr = { kind: "dynFrom", value: raw, type: DYN, loc };
        return { kind: "libCall", fn: "dyn.toNumberCoerce", args: [boxed], type: F64, loc };
      }
      // A union of primitives (`+match[1]` over `string | undefined`) is
      // ToNumber over the union's own arms: numbers unbox, undefined is
      // NaN, null is 0 and strings parse, all without boxing the value.
      if (raw.type.kind === "union") {
        const scalarUnion = lowerPrimitiveUnionNumber(lowerer, raw, expr.operand, loc);
        if (scalarUnion !== null) return scalarUnion;
      }
      // Any other union keeps the checked-dynamic conversion.
      if (coercedUnion(lowerer, raw.type)) {
        const boxed: IrExpr = { kind: "dynFrom", value: raw, type: DYN, loc };
        return { kind: "libCall", fn: "dyn.toNumberCoerce", args: [boxed], type: F64, loc };
      }
      // Unary + is ToNumber; on an already-number operand it's identity,
      // and a STRING operand runs the runtime's ECMA-exact StringToNumber
      // (num.fromString — Number(aString)'s lowering, scr_string.c).

      if (raw.type.kind === "string") {
        return { kind: "libCall", fn: "num.fromString", args: [raw], type: F64, loc };
      }
      if (raw.type.kind === "bool") return booleanToNumber(raw, loc);
      // A Date's number hint answers its time value.
      if (raw.type.kind === "date") return dateNumber(raw);
      const classNumber = classToNumberConversion(lowerer, raw, expr.operand, "unary plus");
      if (classNumber) return classNumber;
      const operand = lowerOperatorNumber(lowerer, raw, loc, expr.operand);
      if (operand.type.kind === "f64") return operand;
      // `+process.argv[2]`: a `string | undefined` (or other primitive
      // union) converts as Number(value) does.
      const unionNumber = lowerPrimitiveUnionNumber(lowerer, raw, expr.operand, loc);
      if (unionNumber) return unionNumber;
      {
        const js = jsUnaryNumber(lowerer, expr, raw);
        if (js) return js;
      }
      operatorUnsupported(lowerer, expr, "+", [raw.type]);
    }
    case ts.SyntaxKind.ExclamationToken: {
      // A DISCARDED negation of a void-typed operand (`!register();`,
      // TS1345 admitted in a JavaScript source): the expression statement
      // drops the boolean, so the operand evaluates once for its effects
      // and its own lowering answers. Reached only through the admitted
      // site (tsc-codes.ts), never by syntax. The site is the void-typed
      // OPERAND, and the query names exactly that node: an admitted
      // discarded negation nested inside this one (`!(() => { !voidCall();
      // return false; })()`) must not consume a boolean this negation reads.
      // A negation whose boolean IS consumed (`!this.route()`) takes the
      // ordinary path below: the admitted site is the same OPERAND node, so
      // the record alone cannot tell the two apart.
      if (discardedNegation(expr) && lowerer.opinionAtNode(expr.operand, 1345))
        return lowerer.lowerExpr(expr.operand);
      // `!runtimeBuffer` over an alias of the Buffer global: Node always
      // defines Buffer (the condition twin is lowerCondition's).
      if (lowerer.isStdlibGlobal(expr.operand, "Buffer"))
        return { kind: "boolLit", value: false, type: BOOL, loc };
      // `!x` is ToBoolean-then-negate: f64/string operands go through toBool.
      const operand = lowerer.ensureBool(
        deferredSlotOr(
          lowerer,
          runtimeOptionalStorageOperand(lowerer, expr.operand) ?? lowerer.lowerExpr(expr.operand),
        ),
        expr.operand,
      );
      return { kind: "unary", op: "!", operand, type: BOOL, loc };
    }
    case ts.SyntaxKind.TildeToken: {
      // `~x`: ToInt32, complement, back to f64 (JS-exact, incl. NaN → -1).
      const raw = lowerer.lowerExpr(expr.operand);
      if (raw.type.kind === "bigint") {
        return { kind: "libCall", fn: "bigint.not", args: [raw], type: BIGINT_T, loc };
      }
      if (raw.type.kind === "dyn")
        return {
          kind: "libCall",
          fn: "dyn.bitwise",
          args: [raw, dynUndefinedExpr(loc), { kind: "strLit", value: "~", type: STRING, loc }],
          type: DYN,
          loc,
        };
      // A checked-dynamic value retains enough JavaScript structure to
      // run exact ToNumber, including the object valueOf/toString
      // protocol. This is the static `any`/JS-lane answer for idioms
      // such as `while (~index)`, where inference may have widened an
      // otherwise numeric slot to the checked-dynamic tree.
      const operand = lowerOperatorNumber(lowerer, raw, loc, expr.operand);
      if (operand.type.kind !== "f64") {
        // ToInt32 of a JavaScript operand that is not statically a number,
        // through the same checked-dynamic conversion the `~`-over-`dyn`
        // arm above runs. An operand whose conversion can answer a BigInt
        // keeps the checked-dynamic result.
        if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
          const bits: IrExpr = {
            kind: "libCall",
            fn: "dyn.bitwise",
            args: [
              lowerer.coerceToExpected(raw, DYN),
              dynUndefinedExpr(loc),
              { kind: "strLit", value: "~", type: STRING, loc },
            ],
            type: DYN,
            loc,
          };
          return numericTypeStaysNumber(lowerer, raw.type)
            ? { kind: "dynCheck", value: bits, type: F64, loc }
            : bits;
        }
        operatorUnsupported(lowerer, expr, "~", [raw.type]);
      }
      return { kind: "unary", op: "~", operand, type: F64, loc };
    }
    case ts.SyntaxKind.PlusPlusToken:
    case ts.SyntaxKind.MinusMinusToken:
      // `++x` / `--x` in expression position: yields the NEW value.
      return lowerIncDec(lowerer, expr, true);
  }
  lowerer.unsupported("SC1090", expr, `syntax '${ts.syntaxKindName(expr.kind)}'`);
}

/** Member updates evaluate the reference once, convert its old value with
 * ToNumeric, store the new value, then yield the old or new numeric value. */
export function lowerIncDec(
  lowerer: Lowerer,
  expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  prefix: boolean,
): IrExpr {
  const loc = locOf(expr);
  const op = expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
  if (!ts.isIdentifier(expr.operand)) {
    const access = expr.operand;
    if (
      (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) ||
      access.questionDotToken
    ) {
      lowerer.unsupported("SC1045", expr, "increment/decrement of this target");
    }
    fenceNodeModuleMutation(lowerer, access, "assignment");
    if (ts.isElementAccessExpression(access)) fenceCopiedKeyedWrite(lowerer, access);
    if (ts.isPropertyAccessExpression(access)) {
      // `this.#x++` on a static private field (private-statics.ts): the
      // brand check, then the field's native global.
      const staticPrivate = staticPrivateUpdateTarget(lowerer, access);
      if (staticPrivate) {
        const update = lowerIncDecTarget(lowerer, expr, staticPrivate.target, prefix);
        return {
          kind: "seqExpr",
          stmts: [staticPrivate.brand],
          result: update,
          type: update.type,
          loc,
        };
      }
      fenceReadonlyExpandoWrite(lowerer, access);
      const ownStatic = staticOwnUpdateTarget(lowerer, access);
      if (ownStatic) return lowerIncDecOwnStatic(lowerer, expr, access, ownStatic, prefix);
      const target = staticFieldWriteTarget(lowerer, access) ?? nsWritableTarget(lowerer, access);
      if (target) {
        return lowerIncDecTarget(lowerer, expr, target, prefix);
      }
    }
    const stmts: IrStmt[] = [];
    const save = (value: IrExpr, name: string): IrExpr => {
      const local = lowerer.declareHiddenLocal(name, value.type);
      stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
      return varRef(local.id, value.type, loc);
    };
    const finish = (read: IrExpr, write: (value: IrExpr) => IrStmt): IrExpr => {
      if (read.type.kind === "bigint") {
        const old = save(read, "%incrementOld");
        const next = save(bigintStep(op, old, loc), "%incrementNext");
        stmts.push(write(next));
        const result = prefix ? next : old;
        return { kind: "seqExpr", stmts, result, type: result.type, loc };
      }
      const old = save(
        read.type.kind === "f64"
          ? read
          : {
              kind: "libCall",
              fn: "dyn.toNumeric",
              args: [lowerer.coerceInto(access, read, DYN)],
              type: DYN,
              loc,
            },
        "%incrementOld",
      );
      const next = save(
        old.type.kind === "f64"
          ? {
              kind: "bin",
              op,
              left: old,
              right: { kind: "numLit", value: 1, type: F64, loc },
              type: F64,
              loc,
            }
          : {
              kind: "libCall",
              fn: "dyn.increment",
              args: [old, { kind: "boolLit", value: op === "+", type: BOOL, loc }],
              type: DYN,
              loc,
            },
        "%incrementNext",
      );
      stmts.push(write(next));
      const result = prefix ? next : old;
      return { kind: "seqExpr", stmts, result, type: result.type, loc };
    };
    const raw = lowerer.lowerExpr(access.expression);
    // A native array's `length` is a writable number: `a.length++` writes
    // length + 1, truncating or growing the storage as Node's length
    // assignment does, and yields the old (postfix) or new (prefix) length.
    if (
      ts.isPropertyAccessExpression(access) &&
      access.name.text === "length" &&
      raw.type.kind === "array"
    ) {
      const receiver = save(raw, "%incrementArray");
      const length: IrExpr = {
        kind: "arrIntrinsic",
        method: "length",
        receiver,
        args: [],
        type: F64,
        loc,
      };
      return finish(length, (value) => ({
        kind: "arraySetLength",
        arr: receiver,
        length: value,
        loc,
      }));
    }
    // Keep native array/byte storage: boxing a native array can create a
    // checked view, which is not a substitute for updating its slot.
    if (
      ts.isElementAccessExpression(access) &&
      (raw.type.kind === "array" || raw.type.kind === "bytes")
    ) {
      const receiver = save(raw, "%incrementArray");
      // An undefined index names the "undefined" property
      // (undefined-index.ts), which a typed array cannot hold.
      const loweredIndex = lowerer.lowerExpr(access.argumentExpression);
      const split =
        raw.type.kind === "bytes"
          ? splitUndefinedIndex(
              lowerer,
              loweredIndex,
              access.argumentExpression,
              locOf(access.argumentExpression),
            )
          : null;
      if (split) stmts.push(...split.stmts);
      const rawIndex =
        split?.index ??
        lowerOptionalIndex(
          lowerer,
          loweredIndex,
          locOf(access.argumentExpression),
          access.argumentExpression,
        );
      const index = save(
        rawIndex.type.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(expr))
          ? { kind: "libCall", fn: "dyn.toNumberCoerce", args: [rawIndex], type: F64, loc }
          : rawIndex,
        "%incrementIndex",
      );
      if (index.type.kind !== "f64")
        lowerer.unsupported("SC1090", access, "incrementing non-number array keys");
      const type = raw.type;
      const read: IrExpr =
        type.kind === "array"
          ? type.elem.kind === "f64"
            ? arrayNumberRead(receiver, index, loc)
            : arrayValueRead(lowerer, receiver, index, type.elem, loc)
          : {
              kind: "bytesIntrinsic",
              method: "get",
              receiver,
              args: [index],
              type: F64,
              loc,
              invalidNaN: true,
            };
      const store = (value: IrExpr): IrStmt =>
        type.kind === "array"
          ? arrayValueStore(
              lowerer,
              receiver,
              index,
              lowerer.coerceInto(access, value, type.elem),
              type.elem,
              loc,
            )
          : {
              kind: "bytesSet",
              arr: receiver,
              index,
              value: lowerer.coerceInto(access, value, F64),
              loc,
            };
      if (!split) return finish(read, store);
      return finish(read, (value) => ({
        kind: "if",
        cond: split.isUndefined,
        then: [undefinedTypedArrayKeyFence(lowerer, access, loc)],
        else_: [store(value)],
        loc,
      }));
    }
    // A union of typed arrays and number arrays (indexed-unions.ts): the
    // element read as a number and the union's element write.
    const indexedArms = indexedUnionArms(lowerer, raw.type);
    if (
      ts.isElementAccessExpression(access) &&
      indexedArms &&
      !isJsSourceFile(ts.getSourceFileOfNode(expr))
    ) {
      const receiver = save(raw, "%incrementArray");
      const index = save(
        lowerOptionalIndex(
          lowerer,
          lowerer.lowerExpr(access.argumentExpression),
          locOf(access.argumentExpression),
          access.argumentExpression,
        ),
        "%incrementIndex",
      );
      if (index.type.kind !== "f64")
        lowerer.unsupported("SC1090", access, "incrementing non-number array keys");
      return finish(
        lowerIndexedUnionNumberRead(lowerer, receiver, indexedArms, index, loc),
        (value) =>
          lowerIndexedUnionWrite(
            lowerer,
            receiver,
            indexedArms,
            index,
            lowerer.coerceInto(access, value, F64),
            loc,
          ),
      );
    }
    // A TS member statically typed number on a checked-dynamic receiver (a
    // class-backed protocol view): the expanded form `o.v = o.v + 1`, its
    // read checked into number like any other read of the member.
    const checkedNumber =
      !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
      raw.type.kind === "dyn" &&
      lowerer.mapTypeOf(lowerer.typeOf(access))?.kind === "f64";
    // A typed callable's ELEMENT is its own-property table entry
    // (`fn[k]++`): the same keyed read-modify-write, over the box.
    const callableBoxed =
      ts.isElementAccessExpression(access) &&
      raw.type.kind === "func" &&
      isCallableTableValue(lowerer, access.expression, raw)
        ? callableBox(lowerer, raw)
        : null;
    // A private name is the field of its class (fieldTarget).
    const privateName =
      ts.isPropertyAccessExpression(access) && ts.isPrivateIdentifier(access.name);
    if (
      (isJsSourceFile(ts.getSourceFileOfNode(expr)) || checkedNumber || callableBoxed !== null) &&
      (raw.type.kind === "dyn" || callableBoxed !== null) &&
      !privateName
    ) {
      const receiver = save(callableBoxed ?? raw, "%incrementReceiver");
      const key = save(
        ts.isElementAccessExpression(access)
          ? lowerer.lowerExprExpecting(access.argumentExpression, DYN)
          : lowerer.coerceInto(
              access,
              { kind: "strLit", value: access.name.text, type: STRING, loc },
              DYN,
            ),
        "%incrementKey",
      );
      const read: IrExpr = { kind: "dynKeyGet", value: receiver, key, type: DYN, loc };
      return finish(checkedNumber ? lowerer.coerceInto(access, read, F64) : read, (value) => ({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keySetComputed",
          args: [receiver, key, lowerer.coerceInto(access, value, DYN)],
          type: VOID,
          loc,
        },
        loc,
      }));
    }
    const target = ts.isPropertyAccessExpression(access)
      ? (lowerer.fieldTarget(access) ?? staticAccessorFieldTarget(lowerer, access))
      : (symbolFieldTarget(lowerer, access) ??
        elementAccessorFieldTarget(lowerer, access, raw) ??
        keyedFieldTarget(lowerer, access, true));
    if (target && lowerer.dynConvertible(target.fieldType)) {
      checkDeferredMemberReceiver(lowerer, target, access);
      target.obj = save(target.obj, "%incrementReceiver");
      /* The accessor's name comes from the key's type; the computed key
       * itself may have effects, and runs after the receiver and before
       * the getter. */
      if (
        ts.isElementAccessExpression(access) &&
        (target.container === "accessor" ||
          target.container === "unionMember" ||
          target.container === "staticAccessor")
      )
        stmts.push({ kind: "exprStmt", expr: lowerer.lowerExpr(access.argumentExpression), loc });
      saveKeyedFieldKey(target, save);
      return finish(lowerer.fieldGetExpr(target, loc, access), (value) =>
        lowerer.fieldSetStmt(
          target,
          lowerer.coerceInto(access, value, target.fieldType),
          loc,
          access,
        ),
      );
    }
    if (isJsSourceFile(ts.getSourceFileOfNode(expr)) && lowerer.dynConvertible(raw.type)) {
      const receiver = save(lowerer.coerceInto(access.expression, raw, DYN), "%incrementReceiver");
      const key = save(
        ts.isElementAccessExpression(access)
          ? lowerer.lowerExprExpecting(access.argumentExpression, DYN)
          : lowerer.coerceInto(
              access,
              { kind: "strLit", value: access.name.text, type: STRING, loc },
              DYN,
            ),
        "%incrementKey",
      );
      return finish({ kind: "dynKeyGet", value: receiver, key, type: DYN, loc }, (value) => ({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keySetComputed",
          args: [receiver, key, lowerer.coerceInto(access, value, DYN)],
          type: VOID,
          loc,
        },
        loc,
      }));
    }
    lowerer.unsupported("SC1045", expr, "increment/decrement of this member target");
  }
  const target = lowerer.resolveWritable(expr.operand);
  if (!target) {
    lowerer.rejectUnresolved(
      expr.operand,
      `increment/decrement of '${expr.operand.text}' (not a writable local or module global)`,
    );
  }
  return lowerIncDecTarget(lowerer, expr, target, prefix);
}

/** Numeric updates read the represented slot once and write the computed
 * value back in that same representation. In particular, an unchecked
 * indexed initializer can leave undefined in an otherwise numeric binding. */ export function lowerIncDecTarget(
  lowerer: Lowerer,
  expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  target: { id: string; type: IrType },
  prefix: boolean,
): IrExpr {
  const loc = locOf(expr);
  const op = expr.operator === ts.SyntaxKind.PlusPlusToken ? "+" : "-";
  if (target.type.kind === "dyn") {
    const old = lowerer.declareHiddenLocal("%numericOld", DYN);
    const next = lowerer.declareHiddenLocal("%numericNext", DYN);
    const read = varRef(target.id, target.type, loc);
    return {
      kind: "seqExpr",
      stmts: [
        {
          kind: "varDecl",
          localId: old.id,
          init: { kind: "libCall", fn: "dyn.toNumeric", args: [read], type: DYN, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: next.id,
          init: {
            kind: "libCall",
            fn: "dyn.increment",
            args: [
              varRef(old.id, DYN, loc),
              { kind: "boolLit", value: op === "+", type: BOOL, loc },
            ],
            type: DYN,
            loc,
          },
          loc,
        },
        { kind: "assign", localId: target.id, value: varRef(next.id, DYN, loc), loc },
      ],
      result: varRef(prefix ? next.id : old.id, DYN, loc),
      type: DYN,
      loc,
    };
  }
  if (target.type.kind === "union") {
    const read = lowerOptionalNumber(
      lowerer,
      varRef(target.id, target.type, loc),
      loc,
      expr.operand,
    );
    if (read.type.kind === "f64") {
      const old = lowerer.declareHiddenLocal("%numericOld", F64);
      const next = lowerer.declareHiddenLocal("%numericNext", F64);
      const result = varRef(prefix ? next.id : old.id, F64, loc);
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: old.id, init: read, loc },
          {
            kind: "varDecl",
            localId: next.id,
            init: {
              kind: "bin",
              op,
              left: varRef(old.id, F64, loc),
              right: numLit(1, loc),
              type: F64,
              loc,
            },
            loc,
          },
          {
            kind: "assign",
            localId: target.id,
            value: lowerer.coerceInto(expr.operand, varRef(next.id, F64, loc), target.type),
            loc,
          },
        ],
        result,
        type: F64,
        loc,
      };
    }
    const bigintRead = lowerOptionalBigint(
      lowerer,
      varRef(target.id, target.type, loc),
      loc,
      expr.operand,
    );
    if (bigintRead) {
      const old = lowerer.declareHiddenLocal("%bigintOld", BIGINT_T);
      const next = lowerer.declareHiddenLocal("%bigintNext", BIGINT_T);
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: old.id, init: bigintRead, loc },
          {
            kind: "varDecl",
            localId: next.id,
            init: bigintStep(op, varRef(old.id, BIGINT_T, loc), loc),
            loc,
          },
          {
            kind: "assign",
            localId: target.id,
            value: lowerer.coerceInto(expr.operand, varRef(next.id, BIGINT_T, loc), target.type),
            loc,
          },
        ],
        result: varRef(prefix ? next.id : old.id, BIGINT_T, loc),
        type: BIGINT_T,
        loc,
      };
    }
  }
  if (target.type.kind === "bigint") {
    const old = lowerer.declareHiddenLocal("%bigintOld", BIGINT_T);
    const next = lowerer.declareHiddenLocal("%bigintNext", BIGINT_T);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: old.id, init: varRef(target.id, BIGINT_T, loc), loc },
        {
          kind: "varDecl",
          localId: next.id,
          init: bigintStep(op, varRef(old.id, BIGINT_T, loc), loc),
          loc,
        },
        { kind: "assign", localId: target.id, value: varRef(next.id, BIGINT_T, loc), loc },
      ],
      result: varRef(prefix ? next.id : old.id, BIGINT_T, loc),
      type: BIGINT_T,
      loc,
    };
  }
  if (target.type.kind !== "f64")
    operatorUnsupported(lowerer, expr, op === "+" ? "++" : "--", [target.type]);
  return { kind: "incDec", op, prefix, localId: target.id, type: F64, loc };
}

/** `Sub.count++` on a static field its class inherits: JavaScript creates an
 * own property on the subclass, so the update reads the value the subclass
 * answers now, computes on it, stores it in the subclass's own storage, and
 * claims the property there. A read through a class below the declarer
 * answers that storage first (staticFieldReadValue). */
function lowerIncDecOwnStatic(
  lowerer: Lowerer,
  expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  access: ts.PropertyAccessExpression,
  ownStatic: NonNullable<ReturnType<typeof staticOwnUpdateTarget>>,
  prefix: boolean,
): IrExpr {
  const loc = locOf(expr);
  const { info, own, found } = ownStatic;
  const type = found.field.type;
  const name = access.name.text;
  const slot = lowerer.declareHiddenLocal("%ownStaticValue", type, true);
  const updated = lowerIncDecTarget(lowerer, expr, { id: slot.id, type }, prefix);
  const result = lowerer.declareHiddenLocal("%ownStaticResult", updated.type);
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: slot.id,
      init: staticFieldReadValue(lowerer, info, name, found, loc),
      loc,
    },
    ...(updated.kind === "seqExpr" ? updated.stmts : []),
    {
      kind: "varDecl",
      localId: result.id,
      init: updated.kind === "seqExpr" ? updated.result : updated,
      loc,
    },
    { kind: "assign", localId: own.value, value: varRef(slot.id, type, loc), loc },
    { kind: "assign", localId: own.flag, value: boolLit(true, loc), loc },
  ];
  return {
    kind: "seqExpr",
    stmts,
    result: varRef(result.id, updated.type, loc),
    type: updated.type,
    loc,
  };
}

/** `++`/`--` on a bigint value: old ± 1n. */
function bigintStep(op: "+" | "-", old: IrExpr, loc: SrcLoc): IrExpr {
  const one: IrExpr = {
    kind: "libCall",
    fn: "bigint.parse",
    args: [{ kind: "strLit", value: "1", type: STRING, loc }],
    type: BIGINT_T,
    loc,
  };
  return {
    kind: "libCall",
    fn: op === "+" ? "bigint.add" : "bigint.sub",
    args: [old, one],
    type: BIGINT_T,
    loc,
  };
}

/** A class instance keeps the own properties a program defines on it in its
 * property bag. An own property there shadows the class's accessor: Node's
 * [[Set]] stops at the receiver's first own descriptor and never walks on to
 * the prototype's setter. `write` lowers the declared-setter write used only
 * when the instance holds no own descriptor of the name. The receiver and the
 * right-hand side run first, as Node evaluates them before [[Set]], so the bag
 * and the descriptor are read only after a right-hand side has had its chance
 * to define the own property. A JavaScript class pays for the test on every
 * accessor write; a typed class only when the program defines an own property
 * of the accessor's name on an instance somewhere (instanceDefinedAccessors).
 * Null for every other target. */
function ownAccessorWrite(
  lowerer: Lowerer,
  target: Extract<FieldTarget, { container: "accessor" }>,
  blame: ts.Node,
  value: IrExpr,
  loc: SrcLoc,
  write: (writeValue: IrExpr) => IrStmt,
): IrStmt | null {
  if (
    target.field.startsWith("#") ||
    target.field.startsWith("%") ||
    target.field.startsWith("sym:")
  )
    return null;
  if (target.obj.type.kind !== "object") return null;
  const info = lowerer.classes.get(target.className);
  if (!info || info.decl === null || runtimeRooted(info)) return null;
  if (
    !lowerer.instanceDefinesAccessor(target.field) &&
    (!isJsSourceFile(ts.getSourceFileOfNode(info.decl)) ||
      !isJsSourceFile(ts.getSourceFileOfNode(blame)))
  )
    return null;
  const receiverValue = target.obj;
  const receiver = lowerer.declareHiddenLocal("%ownAccessorReceiver", receiverValue.type);
  const bag = lowerer.declareHiddenLocal("%ownAccessorBag", DYN);
  const stored = lowerer.declareHiddenLocal("%ownAccessorValue", value.type);
  const descriptor = lowerer.declareHiddenLocal("%ownAccessorDescriptor", DYN);
  const receiverRef = (): IrExpr => varRef(receiver.id, receiverValue.type, loc);
  const bagRef = (): IrExpr => varRef(bag.id, DYN, loc);
  const storedRef = (): IrExpr => varRef(stored.id, stored.type, loc);
  const descriptorRef = (): IrExpr => varRef(descriptor.id, DYN, loc);
  const boxed = (expr: IrExpr): IrExpr => lowerer.coerceToExpected(expr, DYN);
  const key: IrExpr = { kind: "strLit", value: target.field, type: STRING, loc };
  const present: IrExpr = {
    kind: "dynTest",
    test: "undefined",
    value: descriptorRef(),
    negated: true,
    type: BOOL,
    loc,
  };
  // The own descriptor owns the write: its setter runs, or its writable data
  // property is updated in place. A getter-only accessor or a non-writable
  // data property is refused by the runtime, and sloppy code ignores exactly
  // that refusal.
  const writeOwn: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "dyn.bagSet",
      args: [bagRef(), key, boxed(storedRef()), boxed(receiverRef())],
      type: VOID,
      loc,
    },
    loc,
  };
  const ownWriteStmts = (): IrStmt[] =>
    isStrictCode(blame)
      ? [writeOwn]
      : [
          {
            kind: "if",
            // A setter answers, or an own data property is writable: only
            // then does the write reach anything.
            cond: {
              kind: "logical",
              op: "||",
              left: {
                kind: "dynTest",
                test: "undefined",
                negated: true,
                value: {
                  kind: "dynKeyGet",
                  value: descriptorRef(),
                  key: { kind: "strLit", value: "set", type: STRING, loc },
                  type: DYN,
                  loc,
                },
                type: BOOL,
                loc,
              },
              right: {
                kind: "dynTest",
                test: "truthy",
                value: {
                  kind: "dynKeyGet",
                  value: descriptorRef(),
                  key: { kind: "strLit", value: "writable", type: STRING, loc },
                  type: DYN,
                  loc,
                },
                type: BOOL,
                loc,
              },
              type: BOOL,
              loc,
            },
            then: [writeOwn],
            else_: null,
            loc,
          },
        ];
  target.obj = receiverRef();
  return {
    kind: "block",
    body: [
      // Node evaluates the receiver, then the right-hand side, and only then
      // runs [[Set]]: a right-hand side that defines an own property on the
      // receiver changes the descriptor the write must consult, so the bag is
      // read after the value is stored.
      { kind: "varDecl", localId: receiver.id, init: receiverValue, loc },
      { kind: "varDecl", localId: stored.id, init: value, loc },
      {
        kind: "varDecl",
        localId: bag.id,
        init: {
          kind: "call",
          callee: classPropertiesHelper(lowerer, loc, true).name,
          args: [boxed(receiverRef())],
          type: DYN,
          loc,
        },
        loc,
      },
      {
        kind: "if",
        // No bag means the instance has defined no own property at all, so
        // the declared accessor answers and no descriptor is read.
        cond: { kind: "dynTest", test: "undefined", value: bagRef(), type: BOOL, loc },
        then: [write(storedRef())],
        else_: [
          {
            kind: "varDecl",
            localId: descriptor.id,
            init: {
              kind: "libCall",
              fn: "dyn.getOwnPropertyDescriptor",
              args: [bagRef(), boxed(key)],
              type: DYN,
              loc,
            },
            loc,
          },
          // Only a receiver with no own descriptor of the name reaches the
          // class's declared setter.
          { kind: "if", cond: present, then: ownWriteStmts(), else_: [write(storedRef())], loc },
        ],
        loc,
      },
    ],
    loc,
  };
}

/** The write statement for a field target (fieldSet / recordSet / setter
 * call). A write to a getter-only property never gets here in a clean
 * program (tsc's TS2540 is the fence); the rejection is the backstop. */
export function fieldSetStmt(
  lowerer: Lowerer,
  target: FieldTarget,
  value: IrExpr,
  loc: SrcLoc,
  blame: ts.Node,
): IrStmt {
  // A class- or accessor-typed receiver whose value is checked-dynamic (an
  // object made from the class's prototype, whose storage holds the created
  // object): the write is the dynamic keyed store, with Node's [[Set]]
  // semantics. An own property shadows the prototype, a setter runs with the
  // object as `this`, and a data property on the prototype is written
  // through its writability.
  if (
    (target.container === "class" || target.container === "accessor") &&
    target.obj.type.kind === "dyn"
  ) {
    const site = dictionaryWriteSite(blame);
    if (site !== null && knownDictionaryWrite(lowerer, site.receiver, site.rhs))
      return {
        kind: "exprStmt",
        expr: lowerKnownDictionaryWriteValue(
          lowerer,
          site.receiver,
          target.obj,
          target.field,
          value,
          loc,
        ),
        loc,
      };
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.keySet",
        args: [
          target.obj,
          { kind: "strLit", value: target.field, type: STRING, loc },
          lowerer.coerceToExpected(value, DYN),
        ],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  // A write through a brand-checked receiver (checkedPrivateReceiver): the
  // value evaluates first, then the brand check throws, as in Node.
  if (isPrivateWriteReceiver(target.obj) && value.kind !== "varRef") {
    const stored = lowerer.declareHiddenLocal("%privateWriteValue", value.type);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: stored.id, init: value, loc },
        fieldSetStmt(lowerer, target, varRef(stored.id, stored.type, loc), loc, blame),
      ],
      loc,
    };
  }
  // A member write through an unassigned deferred-init field: the value
  // still evaluates first, then the write throws Node's TypeError.
  const deferredSlot =
    target.container === "class" &&
    !(
      (target.field === "message" || target.field === "name") &&
      (target.className === "%Error" || lowerer.isSubclassOf(target.className, "%Error"))
    )
      ? lowerer.deferredFieldSlot(target.obj)
      : null;
  if (target.container === "class" && deferredSlot?.type.kind === "union") {
    const unionId = deferredSlot.type.unionId;
    const undefTag = lowerer.armTag(unionId, UNDEFINED_T);
    const presentTag = lowerer.armTag(unionId, target.obj.type);
    if (undefTag >= 0 && presentTag >= 0) {
      // A value that cannot write anything leaves the field unchanged, so
      // the field is read after it (no snapshot of the slot).
      const late = isSafeToRepeat(deferredSlot) && writeFree(value);
      const receiver = late
        ? null
        : lowerer.declareHiddenLocal("%deferredWriteObject", deferredSlot.type);
      const stored = lowerer.declareHiddenLocal("%deferredWriteValue", value.type);
      const receiverRef = receiver ? varRef(receiver.id, receiver.type, loc) : deferredSlot;
      const result = varRef(stored.id, stored.type, loc);
      const write: IrStmt = {
        kind: "fieldSet",
        obj: {
          kind: "unionNarrow",
          unionId,
          tag: presentTag,
          value: receiverRef,
          type: target.obj.type,
          loc,
        },
        className: target.className,
        field: target.field,
        value: result,
        loc,
      };
      return {
        kind: "exprStmt",
        expr: {
          kind: "seqExpr",
          stmts: [
            ...(receiver
              ? [{ kind: "varDecl" as const, localId: receiver.id, init: deferredSlot, loc }]
              : []),
            { kind: "varDecl", localId: stored.id, init: value, loc },
          ],
          result: {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              unionId,
              tag: undefTag,
              value: receiverRef,
              negated: false,
              type: BOOL,
              loc,
            },
            then: nodeThrowExpr(
              1,
              "",
              `Cannot set properties of undefined (setting '${target.field}')`,
              result.type,
              loc,
            ),
            else_: { kind: "seqExpr", stmts: [write], result, type: result.type, loc },
            type: result.type,
            loc,
          },
          type: result.type,
          loc,
        },
        loc,
      };
    }
  }
  if (target.container === "recordKeyed") return keyedFieldWrite(lowerer, target, value, loc);
  if (target.container === "dynamic")
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.keySet",
        args: [
          target.obj,
          { kind: "strLit", value: target.field, type: STRING, loc },
          lowerer.coerceToExpected(value, DYN),
        ],
        type: VOID,
        loc,
      },
      loc,
    };
  if (
    target.container === "class" &&
    (target.field === "message" || target.field === "name") &&
    (target.className === "%Error" || lowerer.isSubclassOf(target.className, "%Error"))
  )
    return errorPropertyWrite(lowerer, target.obj, value, target.field);
  if (target.container === "errorStackLimit") {
    return {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "error.stackLimitSet", args: [value], type: VOID, loc },
      loc,
    };
  }
  if (target.container === "errorPrepareStackTrace") {
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "error.prepareStackTraceSet",
        args: [lowerer.coerceToExpected(value, DYN)],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  if (target.container === "errorCause") {
    return {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "error.setCause", args: [target.obj, value], type: VOID, loc },
      loc,
    };
  }
  // A record-shaped CHECKER target whose receiver VALUE lives in the checked-dynamic tree:
  // the checked-dynamic keyed write — dyn.keySet (later writes win,
  // insertion order; Node's TypeErrors on non-object receivers), the
  // value converting into the checked-dynamic tree.
  if (
    (target.container === "record" || target.container === "recordOvf") &&
    target.obj.type.kind === "dyn"
  ) {
    const v = lowerer.coerceToExpected(value, DYN);
    if (v.type.kind !== "dyn") {
      lowerer.unsupported(
        "SC1101",
        blame,
        `storing '${lowerer.fmt(value.type)}' values in a checked-dynamic object (the value cannot convert into the checked-dynamic tree)`,
      );
    }
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.keySet",
        args: [target.obj, { kind: "strLit", value: target.field, type: STRING, loc }, v],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  if (target.container === "unionMember") {
    const receiverNode =
      ts.isPropertyAccessExpression(blame) || ts.isElementAccessExpression(blame)
        ? blame.expression
        : undefined;
    if (receiverNode === undefined) {
      lowerer.unsupported("SC1090", blame, `assigning the union member '${target.field}'`);
    }
    const recvType = target.obj.type;
    const recv = lowerer.declareHiddenLocal("%unionSetReceiver", recvType);
    const stored = lowerer.declareHiddenLocal("%unionSetValue", value.type);
    const recvRef = (): IrExpr => varRef(recv.id, recvType, loc);
    const valRef = (): IrExpr => varRef(stored.id, value.type, loc);
    let write: IrStmt | null = null;
    for (let i = target.arms.length - 1; i >= 0; i--) {
      const arm = target.arms[i]!;
      const narrowed: IrExpr = {
        kind: "unionNarrow",
        unionId: target.unionId,
        tag: arm.tag,
        value: recvRef(),
        type: arm.type,
        loc,
      };
      const armTarget = classFieldTarget(lowerer, receiverNode, arm.type, target.field, narrowed);
      if (!armTarget) {
        lowerer.unsupported("SC1090", blame, `assigning the union member '${target.field}'`);
      }
      const armWrite = fieldSetStmt(
        lowerer,
        armTarget,
        lowerer.coerceInto(blame, valRef(), armTarget.fieldType),
        loc,
        blame,
      );
      write =
        write === null
          ? armWrite
          : {
              kind: "if",
              cond: {
                kind: "unionIsTag",
                unionId: target.unionId,
                tag: arm.tag,
                value: recvRef(),
                negated: false,
                type: BOOL,
                loc,
              },
              then: [armWrite],
              else_: [write],
              loc,
            };
    }
    if (write === null) lowerer.unsupported("SC1090", blame, `assigning '${target.field}'`);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: recv.id, init: target.obj, loc },
        { kind: "varDecl", localId: stored.id, init: value, loc },
        write,
      ],
      loc,
    };
  }
  if (target.container === "staticAccessor") {
    const info = lowerer.classes.get(target.className);
    const write = info
      ? staticAccessorWriteValue(lowerer, info, target.field, value, blame, loc)
      : null;
    if (!write) {
      lowerer.unsupported(
        "SC1090",
        blame,
        `assigning the static accessor '${target.field}' of '${target.className}'`,
      );
    }
    return { kind: "exprStmt", expr: write, loc };
  }
  if (target.container === "accessor") {
    const setF = lowerer.findMethodOn(
      lowerer.classes.get(target.className) ?? null,
      `set:${target.field}`,
    );
    if (!setF)
      lowerer.unsupported(
        "SC1090",
        blame,
        `assignment to the getter-only property '${target.field}'`,
      );
    checkRefusedMemberUse(lowerer, setF.declarer, `set:${target.field}`, blame);
    const prototypeOrSetterWrite = (writeValue: IrExpr): IrStmt => {
      // A name the program reflects on some class prototype: the shared
      // prototype view may hold a replaced setter (or a data property a
      // definition put there), so write through it with the instance as the
      // receiver, as Node's [[Set]] walks the prototype chain.
      if (lowerer.prototypeMethodAccesses.has(target.field) && prototypeViewable(setF.declarer)) {
        // The write names the receiver twice; an effectful expression
        // (`make().x = 1`) runs once, into a hidden local.
        const receiverValue = lowerer.coerceToExpected(target.obj, DYN);
        const stable =
          isSafeToRepeat(receiverValue) || lowerer.fnStack.length === 0
            ? null
            : lowerer.declareHiddenLocal("%prototypeReceiver", DYN);
        const receiver = (): IrExpr =>
          stable === null ? receiverValue : varRef(stable.id, DYN, loc);
        // Node's [[Set]] starts at the receiver: the receiver's own class's
        // prototype may replace what the class that declares the setter put
        // there, and a base-class parameter can hold any subclass instance.
        const view = receiverPrototypeView(
          lowerer,
          lowerer.classes.get(target.className) ?? null,
          setF.declarer,
          receiver(),
          loc,
        );
        if (view && view.start.prototypeReflectionRefusal === undefined) {
          const setCall: IrExpr = {
            kind: "libCall",
            fn: "dyn.reflectSet",
            args: [
              view.prototype,
              lowerer.coerceToExpected(
                { kind: "strLit", value: target.field, type: STRING, loc },
                DYN,
              ),
              lowerer.coerceToExpected(writeValue, DYN),
              receiver(),
            ],
            type: BOOL,
            loc,
          };
          // The runtime answers Node's [[Set]] across the view with a bool
          // instead of throwing, so the refusal is the assignment's own: a
          // property the walk finds getter-only (the derived class's override
          // shadows the inherited pair) throws here in strict code and is
          // dropped in sloppy code, exactly as Node's [[Set]] decides.
          const store: IrStmt = isSloppyAt(lowerer, loc)
            ? { kind: "exprStmt", expr: setCall, loc }
            : {
                kind: "if",
                cond: { kind: "unary", op: "!", operand: setCall, type: BOOL, loc },
                then: [
                  {
                    kind: "exprStmt",
                    expr: getterOnlyWriteThrow(target.field, loc),
                    loc,
                  },
                ],
                else_: null,
                loc,
              };
          if (stable === null) return store;
          return {
            kind: "block",
            body: [{ kind: "varDecl", localId: stable.id, init: receiverValue, loc }, store],
            loc,
          };
        }
      }
      return {
        kind: "exprStmt",
        expr: lowerer.accessorCall(
          target.className,
          `set:${target.field}`,
          target.obj,
          [writeValue],
          VOID,
          loc,
        ),
        loc,
      };
    };
    // Node's [[Set]] consults the receiver's own descriptor before it walks
    // the prototype chain: an own accessor a program defined on a JavaScript
    // class instance answers the write, not the class's accessor.
    return (
      ownAccessorWrite(lowerer, target, blame, value, loc, prototypeOrSetterWrite) ??
      prototypeOrSetterWrite(value)
    );
  }
  // Record accessor properties: the write calls the %set: closure with
  // the coerced value. A getter-only write never gets here in a clean
  // program (tsc's TS2540); the rejection is the backstop.
  if (target.container === "recordAccessor") {
    if (!target.setType) {
      lowerer.unsupported(
        "SC1090",
        blame,
        `assignment to the getter-only property '${target.field}'`,
      );
    }
    const closure: IrExpr = {
      kind: "recordGet",
      obj: target.obj,
      shapeId: target.shapeId,
      field: `%set:${target.field}`,
      type: target.setType,
      loc,
    };
    return {
      kind: "exprStmt",
      expr: { kind: "callValue", callee: closure, args: [value], type: VOID, loc },
      loc,
    };
  }
  // Overflow dot writes: the bracket write with a literal key — a pure
  // overflow insert (recordKeySet, overflowOnly: the name declares no
  // field, so no declared collision exists to validate). The value was
  // coerced into the index-value slot type by the caller.
  if (target.container === "recordOvf") {
    return {
      kind: "recordKeySet",
      obj: target.obj,
      shapeId: target.shapeId,
      key: { kind: "strLit", value: target.field, type: STRING, loc },
      value,
      overflowOnly: true,
      loc,
    };
  }
  if (target.container === "class")
    return {
      kind: "fieldSet",
      obj: target.obj,
      className: target.className,
      field: target.field,
      value,
      ...(isStrictCode(blame) ? {} : { sloppy: true as const }),
      loc,
    };
  return {
    kind: "recordSet",
    obj: target.obj,
    shapeId: target.shapeId,
    field: target.field,
    value,
    loc,
  };
}

/** The unasserted operand of a member access spelled through `as`/`<>`
 * views (`(x as { k: string }).k`, parenthesized), or null when the
 * receiver carries no assertion. Node erases the assertion, so the member
 * lives on the object the operand names. */
function assertedOperandOf(access: ts.PropertyAccessExpression): ts.Expression | null {
  let node: ts.Expression = access.expression;
  let asserted = false;
  while (true) {
    if (ts.isParenthesizedExpression(node)) node = node.expression;
    else if (ts.isAsExpression(node) || ts.isTypeAssertion(node)) {
      node = node.expression;
      asserted = true;
    } else break;
  }
  return asserted ? node : null;
}

/** `(u as { k: T }).k op= v` where `u` is a union of record layouts.
 * fieldTarget declines because the ASSERTED view is not the value's own
 * layout, and the assertion's conversion would build a copy the write
 * would be lost in. Node mutates the object the operand names, so address
 * the one arm whose layout holds `k` at the asserted type through the
 * checked single-arm extraction: a value of any other arm throws instead
 * of writing a member its layout cannot carry. Null for every other
 * shape (the caller keeps its refusal). */
function assertedUnionFieldTarget(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): FieldTarget | null {
  if (ts.isPrivateIdentifier(access.name)) return null;
  const operand = assertedOperandOf(access);
  if (operand === null) return null;
  const asserted = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  if (asserted?.kind !== "record") return null;
  const assertedField = lowerer.shapes
    .get(asserted.shapeId)
    ?.fields.find((f) => f.name === access.name.text);
  if (!assertedField) return null;
  // Decide from the mapped operand first: the probe must not lower (or
  // convert) anything a declined call would leave behind.
  const operandType = lowerer.mapTypeOf(lowerer.typeOf(operand));
  if (operandType?.kind !== "union") return null;
  const declared = lowerer.unions.get(operandType.unionId);
  if (!declared) return null;
  const shapeIds: string[] = [];
  for (const arm of declared.arms) {
    if (arm.kind !== "record") continue;
    const field = lowerer.shapes.get(arm.shapeId)?.fields.find((f) => f.name === access.name.text);
    if (field !== undefined && typeEquals(field.type, assertedField.type))
      shapeIds.push(arm.shapeId);
  }
  // The assertion naming the one arm itself is an identity view the
  // ordinary field target already addresses.
  if (shapeIds.length !== 1 || shapeIds[0] === asserted.shapeId) return null;
  const value = lowerer.lowerExpr(operand);
  if (value.type.kind !== "union") return null;
  let arm: IrType | null = null;
  for (const candidate of lowerer.unions.get(value.type.unionId)?.arms ?? []) {
    if (candidate.kind === "record" && candidate.shapeId === shapeIds[0]) {
      arm = candidate;
      break;
    }
  }
  if (arm === null || arm.kind !== "record") return null;
  const loc = locOf(access);
  const helper = lowerer.narrowedArmHelper(value.type.unionId, arm, loc);
  if (helper === null) return null;
  return {
    container: "record",
    obj: lowerer.checkedNarrowCall(helper, value, arm, loc),
    shapeId: arm.shapeId,
    field: access.name.text,
    fieldType: assertedField.type,
  };
}

export function lowerFieldCompoundValue(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  op: CompoundOp,
  rhsNode: ts.Expression | null,
  loc: SrcLoc,
  providedTarget?: FieldTarget,
  /** An element access's computed key, evaluated for its effects after the
   * receiver and before the getter (the accessor names the property from
   * the key's type, so the expression itself has no other reader). */
  computedKey?: () => IrExpr,
): IrExpr {
  if (access.expression.kind === ts.SyntaxKind.SuperKeyword) {
    lowerer.unsupported(
      "SC1090",
      access,
      "compound assignment through 'super' (read and write separately)",
    );
  }
  // `this.#x op= v` on a static private field (private-statics.ts): the
  // brand check, then the field's native global read before the right side.
  if (
    ts.isPropertyAccessExpression(access) &&
    rhsNode !== null &&
    ts.isBinaryExpression(access.parent) &&
    access.parent.left === access
  ) {
    const staticPrivate = staticPrivateUpdateTarget(lowerer, access);
    if (staticPrivate) {
      const { target } = staticPrivate;
      const value = lowerCompoundValueToTarget(lowerer, access.parent, op, target);
      return {
        kind: "seqExpr",
        stmts: [staticPrivate.brand],
        result: { kind: "assignExpr", localId: target.id, value, type: target.type, loc },
        type: target.type,
        loc,
      };
    }
  }
  const body: IrStmt[] = [];
  const save = (value: IrExpr, name: string): IrExpr => {
    const local = lowerer.declareHiddenLocal(name, value.type);
    body.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
    return varRef(local.id, value.type, value.loc);
  };
  // A native array's `length` is a writable number. `a.length op= rhs`
  // reads the length, evaluates the right side, combines, then writes the
  // result back through the same grow/truncate path as `a.length = n`
  // (arraySetLength), yielding that result. The receiver and the length
  // read are saved before the right side, as JavaScript's reference
  // evaluation orders them.
  if (ts.isPropertyAccessExpression(access) && access.name.text === "length" && rhsNode !== null) {
    const probed = tryLowerExpression(lowerer, access.expression);
    if (probed?.type.kind === "array") {
      const receiver = save(lowerer.lowerExpr(access.expression), "%compoundArray");
      const length: IrExpr = {
        kind: "arrIntrinsic",
        method: "length",
        receiver,
        args: [],
        type: F64,
        loc,
      };
      const old = save(length, "%compoundOld");
      const rhs = save(lowerer.lowerExprExpecting(rhsNode, F64), "%compoundRhs");
      const value = save(
        { kind: "bin", op, left: old, right: rhs, type: F64, loc },
        "%compoundResult",
      );
      body.push({ kind: "arraySetLength", arr: receiver, length: value, loc });
      return { kind: "seqExpr", stmts: body, result: value, type: value.type, loc };
    }
  }
  // A CHECKED-DYNAMIC receiver (`context.actual++` — test/common's call
  // accounting; dot spelling only — symbol-keyed element targets are
  // static fields): read the member (dynKeyGet), VALIDATE it as a
  // number (dynCheck — a non-number member throws the catchable
  // TypeError where JS would ToNumber-coerce; it throws instead of
  // producing NaN — SEMANTICS.md), combine, write back (dyn.keySet). The
  // receiver and member read are saved before evaluating the RHS.
  if (ts.isPropertyAccessExpression(access)) {
    let probed = tryLowerExpression(lowerer, access.expression);
    const staticClass =
      probed?.type.kind === "classval" ? lowerer.classes.get(probed.type.className) : undefined;
    // A statically known member that the class value's table does not carry
    // (a class whose only runtime static is its `Symbol.hasInstance` hook)
    // updates its own storage, as it would without the hook; a member the
    // class does not declare at all is a property of the class object.
    const staticMember =
      staticClass && !ts.isPrivateIdentifier(access.name)
        ? findStaticOn(lowerer, staticClass, access.name.text)
        : undefined;
    if (
      probed &&
      staticClass &&
      hasRuntimeStatics(staticClass) &&
      (!staticMember || runtimeStaticDefines(lowerer, staticClass, access.name.text))
    )
      probed = lowerer.coerceToExpected(probed, DYN);
    // A private name is the field of its class (fieldTarget).
    if (probed?.type.kind === "dyn" && !ts.isPrivateIdentifier(access.name)) {
      const receiver = save(probed, "%compoundReceiver");
      const key: IrExpr = {
        kind: "strLit",
        value: access.name.text,
        type: STRING,
        loc: locOf(access.name),
      };
      const read = save(
        { kind: "dynKeyGet", key, value: receiver, type: DYN, loc },
        "%compoundOld",
      );
      const cur: IrExpr = { kind: "dynCheck", value: read, type: F64, loc };
      const rawRhs: IrExpr = rhsNode
        ? lowerer.lowerExpr(rhsNode)
        : { kind: "numLit", value: 1, type: F64, loc };
      // A `null`/`undefined` literal right side has no value of its own to
      // hold in the temporary. In a JavaScript source `+` is the abstract
      // operation (ToNumber for arithmetic, ToString for a string left
      // operand — `s += null` appends "null"), so the unit crosses as the
      // dynamic null rather than as the number it would convert to.
      const rhs = save(
        rawRhs.kind === "unitLit"
          ? isJsSourceFile(ts.getSourceFileOfNode(access))
            ? lowerer.coerceToExpected(rawRhs, DYN)
            : lowerOperatorNumber(lowerer, rawRhs, loc)
          : rawRhs,
        "%compoundRhs",
      );
      if (isJsSourceFile(ts.getSourceFileOfNode(access)) && lowerer.dynConvertible(rhs.type)) {
        const numeric = ["-", "*", "/", "%", "**"].includes(op);
        const right = lowerer.coerceToExpected(rhs, DYN);
        const value = save(
          {
            kind: "libCall",
            fn: op === "+" ? "dyn.add" : numeric ? "dyn.arithmetic" : "dyn.bitwise",
            args:
              op === "+"
                ? [read, right]
                : [read, right, { kind: "strLit", value: op, type: STRING, loc }],
            type: DYN,
            loc,
          },
          "%compoundResult",
        );
        body.push({
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.keySet",
            args: [receiver, key, value],
            type: VOID,
            loc,
          },
          loc,
        });
        return { kind: "seqExpr", stmts: body, result: value, type: DYN, loc };
      }
      // A member the checker types as a string (`detail.text += chunk`,
      // where the program holds values of the record type as checked-dynamic
      // values): the member validates as a string, as it validates as a
      // number below, and the right side appends as it does to a string
      // field.
      if (
        op === "+" &&
        rhsNode !== null &&
        lowerer.mapTypeOf(lowerer.typeOf(access))?.kind === "string"
      ) {
        const old: IrExpr = { kind: "dynCheck", value: read, type: STRING, loc };
        const appended = concatOperand(lowerer, rhs, rhsNode);
        const value = save(
          { kind: "strConcat", left: old, right: appended, type: STRING, loc },
          "%compoundResult",
        );
        const boxed: IrExpr = { kind: "dynFrom", value, type: DYN, loc };
        body.push({
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.keySet",
            args: [receiver, { ...key }, boxed],
            type: VOID,
            loc,
          },
          loc,
        });
        return { kind: "seqExpr", stmts: body, result: value, type: value.type, loc };
      }
      const numericRhs: IrExpr =
        rhs.type.kind === "dyn"
          ? { kind: "dynCheck", value: rhs, type: F64, loc: rhs.loc }
          : lowerOperatorNumber(lowerer, rhs, loc);
      if (numericRhs.type.kind !== "f64") {
        // Name the member as the checker types it: this path reads it as a
        // number, which is its own assumption, not the member's type.
        const memberTs = lowerer.typeOf(access);
        const member =
          (memberTs.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
            ? DYN
            : (lowerer.mapTypeOf(memberTs) ?? F64);
        compoundUnsupported(lowerer, access, op, member, numericRhs.type);
      }
      const value = save(
        { kind: "bin", op, left: cur, right: numericRhs, type: F64, loc },
        "%compoundResult",
      );
      const boxed: IrExpr = { kind: "dynFrom", value, type: DYN, loc };
      body.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keySet",
          args: [receiver, { ...key }, boxed],
          type: VOID,
          loc,
        },
        loc,
      });
      return { kind: "seqExpr", stmts: body, result: value, type: value.type, loc };
    }
  }
  // The ordinary field target first: every write that resolved before keeps
  // its byte-identical lowering. The asserted union view only answers where
  // that target declined (SC1090 before this).
  const targetOf = (): FieldTarget | null =>
    ts.isPropertyAccessExpression(access)
      ? (lowerer.fieldTarget(access) ??
        staticAccessorFieldTarget(lowerer, access) ??
        assertedUnionFieldTarget(lowerer, access))
      : (symbolFieldTarget(lowerer, access) ?? keyedFieldTarget(lowerer, access, true));
  const target = providedTarget ?? targetOf();
  if (!target)
    lowerer.unsupported("SC1090", access, "compound assignment to unsupported field targets");
  checkDeferredMemberReceiver(lowerer, target, access);
  target.obj = save(target.obj, "%compoundReceiver");
  if (computedKey !== undefined) body.push({ kind: "exprStmt", expr: computedKey(), loc });
  saveKeyedFieldKey(target, save);
  // Accessors observe getter, RHS side effects, then setter, all through
  // the saved receiver.
  const fieldRead = lowerOptionalStringRead(
    lowerer,
    lowerer.fieldGetExpr(target, locOf(access), access),
    access,
    rhsNode,
    op,
    save,
    loc,
  );
  // `+=` on a stored string field reads it into a mutable local, so the
  // concat below can append to that local in place.
  const storedString =
    op === "+" &&
    fieldRead.type.kind === "string" &&
    target.fieldType.kind === "string" &&
    (target.container === "class" || target.container === "record");
  let read: IrExpr;
  if (storedString) {
    const old = declareContextLocal(
      lowerer.ctx,
      "%compoundOld",
      STRING,
      true,
      undefined,
      undefined,
    );
    body.push({ kind: "varDecl", localId: old.id, init: fieldRead, loc: fieldRead.loc });
    read = varRef(old.id, STRING, fieldRead.loc);
  } else {
    read = save(fieldRead, "%compoundOld");
  }
  // A `null`/`undefined` literal right side converts before it reaches the
  // temporary: a local cannot hold a bare unit value. Every other right side
  // keeps its own type in the temporary, as before.
  const rawRhs: IrExpr = rhsNode
    ? lowerer.lowerExpr(rhsNode)
    : { kind: "numLit", value: 1, type: F64, loc };
  // `s += null` on a STRING field appends "null": the abstract `+` converts
  // the unit to its primitive and, with a string left operand, to a string.
  // The unit has no value of its own to hold in the temporary, so it crosses
  // as the dynamic null; every other compound operation converts it to a
  // number (`n += null` adds 0).
  const unitConcat =
    rawRhs.kind === "unitLit" &&
    read.type.kind === "string" &&
    isJsSourceFile(ts.getSourceFileOfNode(access));
  const rhs = save(
    rawRhs.kind === "unitLit"
      ? unitConcat
        ? lowerer.coerceToExpected(rawRhs, DYN)
        : lowerOperatorNumber(lowerer, rawRhs, loc)
      : rawRhs,
    "%compoundRhs",
  );
  const numericRhs: IrExpr =
    rhs.type.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(access))
      ? { kind: "dynCheck", value: rhs, type: F64, loc: rhs.loc }
      : lowerOperatorNumber(lowerer, rhs, loc);
  let value: IrExpr;
  let appended: IrExpr | null = null;
  const numericRead = lowerOptionalNumber(lowerer, read, loc, access);
  const bigintValue = rhsNode ? bigintCompoundValue(op, read, rhs, loc) : null;
  if (op === "+" && read.type.kind === "string") {
    appended = concatOperand(lowerer, rhs, rhsNode ?? access);
    value = { kind: "strConcat", left: read, right: appended, type: STRING, loc };
  } else if (numericRead.type.kind === "f64" && numericRhs.type.kind === "f64") {
    value = { kind: "bin", op, left: numericRead, right: numericRhs, type: F64, loc };
  } else if (bigintValue) {
    value = bigintValue;
  } else if (
    (target.fieldType.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(access))) ||
    // An untyped right operand: the expanded `o.f = o.f op rhs`; the field
    // write below checks the result into the declared field type.
    (rhs.type.kind === "dyn" &&
      lowerer.dynConvertible(read.type) &&
      lowerer.dynConvertible(target.fieldType))
  ) {
    value = dynCompoundValue(
      op,
      lowerer.coerceToExpected(read, DYN),
      lowerer.coerceToExpected(rhs, DYN),
      loc,
    );
  } else {
    compoundUnsupported(lowerer, access, op, read.type, rhs.type);
  }
  if (
    storedString &&
    read.kind === "varRef" &&
    appended !== null &&
    appended.type.kind === "string"
  ) {
    // The field gives up its value before the concat (no code runs in
    // between: both operands are already strings), and the concat is the
    // self-append `old = old + rhs`, which hands the local's reference to
    // the runtime: the old string is then uniquely owned unless something
    // else holds it, and is appended to in place. Repeated `this.text += s`
    // is linear rather than a copy per append.
    //
    // A right side that is not a string yet (a number, `string | undefined`,
    // an object with its own toString) converts into a temporary FIRST: the
    // conversion may run program code or throw, and it then still finds the
    // old value in the field, as it does in JavaScript, where the field is
    // written only after the conversion.
    const suffix = rhs.type.kind === "string" ? appended : save(appended, "%compoundSuffix");
    const oldId = read.localId;
    const oldLoc = read.loc;
    const oldRef = (): IrExpr => varRef(oldId, STRING, oldLoc);
    const concat: IrExpr = {
      kind: "strConcat",
      left: oldRef(),
      right: suffix,
      type: STRING,
      loc,
    };
    body.push(
      lowerer.fieldSetStmt(target, { kind: "strLit", value: "", type: STRING, loc }, loc, access),
      { kind: "assign", localId: oldId, value: concat, loc },
      lowerer.fieldSetStmt(target, oldRef(), loc, access),
    );
    return { kind: "seqExpr", stmts: body, result: oldRef(), type: STRING, loc };
  }
  const result = save(value, "%compoundResult");
  body.push(
    lowerer.fieldSetStmt(target, lowerer.coerceInto(access, result, target.fieldType), loc, access),
  );
  return { kind: "seqExpr", stmts: body, result, type: result.type, loc };
}

/** `+=` on an OPTIONAL string field (`label?: string`, `errorMessage:
 * string | undefined`). JavaScript reads the absent value as a value and
 * the abstract `+` converts it with ToString, so `label += "x"` on a label
 * nobody set appends the text "undefined"; the compiler's string concat
 * needs a string operand, which the declared `string | undefined` slot is
 * not. The checker may also have narrowed the slot to `string` at this site
 * (an earlier assignment — `block.label = block.label || ""` — or a typeof
 * guard); then the absent arm cannot run, and the read narrows through the
 * string arm, trapping like every checked narrowing. Null conversions leave
 * the read alone: the compound's own fences answer those. */
function lowerOptionalStringRead(
  lowerer: Lowerer,
  read: IrExpr,
  access: ts.Node,
  rhsNode: ts.Node | null,
  op: string,
  save: (value: IrExpr, name: string) => IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (op !== "+" || read.type.kind !== "union") return read;
  const unionId = read.type.unionId;
  const absentTag = lowerer.armTag(unionId, UNDEFINED_T);
  const presentTag = lowerer.armTag(unionId, STRING);
  if (absentTag < 0 || presentTag < 0) return read;
  const present = lowerer.stripUndefinedArm(read.type);
  if (present.kind !== "string") return read;
  const stable = save(read, "%compoundOldUnion");
  const stringArm = (): IrExpr => ({
    kind: "unionNarrow",
    unionId,
    tag: presentTag,
    value: stable,
    type: STRING,
    loc,
  });
  // The checker proved the slot holds a string here: extract it, and a
  // lying binding throws the catchable TypeError instead of appending to a
  // value Node would have converted.
  if (lowerer.mapTypeOf(lowerer.typeOf(access))?.kind === "string") {
    const helper = lowerer.narrowedArmHelper(unionId, STRING, loc);
    return helper ? lowerer.checkedNarrowCall(helper, stable, STRING, loc) : stringArm();
  }
  // An absent value appends its ToString, which is a string only when the
  // right operand is one too (`undefined + 1` is NaN in JavaScript). Any
  // other right side keeps the union read for the compound below, which
  // takes the value already evaluated here: a getter runs once.
  if (rhsNode === null || lowerer.mapTypeOf(lowerer.typeOf(rhsNode))?.kind !== "string")
    return stable;
  return {
    kind: "ternary",
    cond: {
      kind: "unionIsTag",
      unionId,
      tag: absentTag,
      negated: false,
      value: stable,
      type: BOOL,
      loc,
    },
    then: { kind: "strLit", value: "undefined", type: STRING, loc },
    else_: stringArm(),
    type: STRING,
    loc,
  };
}

/** Node's TypeError for a write a getter-only accessor refused: "Cannot set
 * property x which has only a getter", the wording throwingSetterFn
 * (lower-classes.ts) throws for the same refusal when the write reaches the
 * class's own dispatch, so one refusal reads the same whichever path the
 * write took. Node names the receiver's class as well ("of #<Sub>"); the
 * differential contract is stdout and the exit code. */
function getterOnlyWriteThrow(field: string, loc: SrcLoc): IrExpr {
  return nodeThrowExpr(1, "", `Cannot set property ${field} which has only a getter`, VOID, loc);
}
