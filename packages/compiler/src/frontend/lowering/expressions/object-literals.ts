import { keyedHelperName } from "../stable-names.js";
import { dateJsonType, isDateJsonSource } from "../builtins/dates.js";
import { createRequireLoaderValue } from "../builtins/module-resolution.js";
import { dynUndefinedExpr, numLit, strLit, varRef } from "../../../ir/build.js";
import { pathModuleSpreadSource } from "../lower-builtin-values.js";
import { InternalCompilerError } from "../../../errors.js";
import * as ts from "../../ts7/adapter.js";
import {
  withoutParentheses,
  withoutParenthesesAssertionsNonNull,
} from "../../outer-expressions.js";
import {
  BOOL,
  DYN,
  F64,
  REF_TRUTHY_KINDS,
  RUNTIME_ERROR_CLASSES,
  STRING,
  UNDEFINED_T,
  VOID,
  arrayOf,
  canDynCheckTo,
  classDynViewSupported,
  isClassOwnEnumerableFieldName,
  isUnitType,
  shapeHasAccessorSlots,
  sortArms,
  typeEquals,
} from "../../../ir/ir.js";
import type {
  IrExpr,
  IrLocal,
  IrRecordField,
  IrRecordShape,
  IrStmt,
  IrType,
  IrUnionDef,
  SrcLoc,
} from "../../../ir/ir.js";
import { isCjsExportTableLiteral, isJsSourceFile, locOf } from "../../program.js";
import { NARROW_FIRST } from "../surfaces.js";
import {
  recordShapeMismatchDiag,
  unionLiteralMismatchDiag,
} from "../../../diagnostics/diagnostic.js";
import { PoisonError, jsFuncNameOf, neverTaintedJsType } from "../lowerer.js";
import type { Lowerer } from "../lowerer.js";
import type { SpreadFieldGuarantee } from "../class-attributes.js";
import type { ClassInfo } from "../lower-classes.js";
import { lowerDeclaredMemberLiteral, viewLiteralStorage, viewTargetOf } from "../view-literals.js";
import { lowerIndexMergeHelper } from "../containers/indexed-objects.js";
import type { IndexMergeContributor } from "../containers/indexed-objects.js";
import type { KeyOrderSegment, WidthSegment } from "../key-order-witness.js";
import { lowerEnumObjectValue } from "../enum-objects.js";
import { recordMayKeepSource } from "../record-sources.js";
import { widthFromOverflow } from "../coercions/structural-plans.js";
import {
  PERF_ENTRY_MARKER,
  X509_PUBLIC_KEY_FIELD,
  isGenericCallableMemberType,
  jsOpenObjectType,
} from "../../type-mapper.js";
import { isSafeToRepeat } from "./evaluation-safety.js";
import { flowTypeOnlyNarrows } from "./binary.js";
import { spreadsProxyIdentity } from "./proxy-sources.js";
import { tryLowerExpression } from "./try-lower-expression.js";
import {
  classSymbolKeyOf,
  fenceSymbolFieldCopy,
  symbolFieldDisplayName,
} from "../symbol-fields.js";
import { planUnionRetag } from "../union-retag.js";
import { literalValues } from "../../literal-values.js";
import { jsHoldsDynObject, runtimeOptionalStorageOperand } from "../lower-exprs.js";
import { isIslandImportBinding } from "../lower-node-island.js";
import { builtinGlobalValue } from "./property-access.js";
import { holdsEvolvingArray } from "../lower-stmts.js";
import { builtinNamespaceValue } from "../builtin-namespaces.js";
import { tsUntypedGlobalValue } from "../global-values.js";
import { consoleOwnKeysObject, isConsoleObjectRead } from "../coercions/console-records.js";

/** `{ a: 1, b: "x" }` → recordLit. The record type comes from the
 * contextual type when tsc has one (annotated declarations, arguments,
 * nested literals) and from the literal's own type otherwise — both intern
 * to the same shapeId unless width subtyping is in play (an `as` cast can
 * smuggle a wider/narrower literal past tsc's freshness check), which the
 * exact-shape checks below reject with SC2002. Fields lower IN SOURCE
 * ORDER: JS evaluates property values in source order. */
/** `{ [KEY]: v }` where KEY is a compile-time-known string or number:
 * the key folds into an ordinary (spelled) property name — the record
 * shape is exactly what tsc computed for the literal (the late-bound
 * name IS the checker's literal type), so the fold is just spelling.
 * PURE key forms only, so skipping the key's evaluation is exact (JS
 * evaluates the key before the value; effectful expressions keep the
 * fence): any side-effect-free expression — identifiers, property
 * chains with no accessor on them (enum members, `other.name` reads),
 * literals, parenthesized/as-wrapped forms, operators over those —
 * whose checker type is ONE string or number literal (or a union whose
 * arms all spell the same name — `E1.x || E2.x` where both are 0).
 * Number keys take JS's canonical spelling (`{ [E.member]: v }` stores
 * "0" — ToPropertyKey), exactly the name tsc late-bound. Templates
 * fold structurally span by span as well (a template of literals whose
 * checker type widened still spells one string). Symbol-typed and
 * runtime-valued keys stay out. */
function literalComputedKey(lowerer: Lowerer, name: ts.ComputedPropertyName): string | null {
  return foldedStringKeyOf(lowerer, name.expression);
}

export function foldedStringKeyOf(lowerer: Lowerer, expr: ts.Expression): string | null {
  if (ts.isParenthesizedExpression(expr)) return foldedStringKeyOf(lowerer, expr.expression);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) {
    // Structural fold first — exact even where the checker widened the
    // template's own type; the general type-directed fold below is the
    // fallback (a template the checker DID type as one literal).
    let out = expr.head.text;
    let folded = true;
    for (const span of expr.templateSpans.nodes) {
      const part = foldedStringKeyOf(lowerer, span.expression);
      if (part === null) {
        folded = false;
        break;
      }
      out += part + span.literal.text;
    }
    if (folded) return out;
  }
  // The general fold: a PURE expression whose checker type spells one
  // property name. An as-cast folds by its OWN checker type — that is
  // the name tsc late-bound the property under, so shape and storage
  // stay one name (the standard trust-the-checker bet); a cast that
  // WIDENS to string un-late-binds the property, its type is no literal,
  // and the fence stays.
  if (!pureKeyExpr(lowerer, expr)) return null;
  return literalKeySpellingOf(lowerer.typeOf(expr));
}

/** The property-name spelling of a single-literal checker type: string
 * literals directly, number literals in JS's canonical ToString spelling
 * (enum members included — their literal flags carry the value), and
 * unions whose arms all spell the SAME name (`E1.x || E2.x` — two enum
 * literal types, one value). Null for everything else. */
function literalKeySpellingOf(t: ts.Type): string | null {
  if (t.isStringLiteralType()) return t.value;
  if (t.isNumberLiteralType()) return String(t.value);
  if (t.isUnionType()) {
    let out: string | null = null;
    for (const arm of ts.constituentTypes(t)) {
      const s = arm.isStringLiteralType()
        ? arm.value
        : arm.isNumberLiteralType()
          ? String(arm.value)
          : null;
      if (s === null || (out !== null && s !== out)) return null;
      out = s;
    }
    return out;
  }
  return null;
}

/** True iff evaluating `expr` can have no observable effect, so a fold
 * may skip it: literals, identifier reads, property chains whose every
 * member is a plain field/enum member (an accessor anywhere on the chain
 * is a call), operators and casts over those. Calls, `new`, assignments,
 * and element accesses stay impure. */
function pureKeyExpr(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr))
    return pureKeyExpr(lowerer, expr.expression);
  if (ts.isAsExpression(expr) || ts.isTypeAssertion(expr))
    return pureKeyExpr(lowerer, expr.expression);
  if (ts.isIdentifier(expr)) return true;
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) return true;
  if (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (ts.isPropertyAccessExpression(expr)) {
    const sym = lowerer.checker.getSymbolAtLocation(expr.name);
    if (sym && sym.flags & (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor)) return false;
    return pureKeyExpr(lowerer, expr.expression);
  }
  if (
    ts.isPrefixUnaryExpression(expr) &&
    (expr.operator === ts.SyntaxKind.MinusToken ||
      expr.operator === ts.SyntaxKind.PlusToken ||
      expr.operator === ts.SyntaxKind.ExclamationToken ||
      expr.operator === ts.SyntaxKind.TildeToken)
  ) {
    return pureKeyExpr(lowerer, expr.operand);
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    const pureOp =
      op === ts.SyntaxKind.AmpersandAmpersandToken ||
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken ||
      (op >= ts.SyntaxKind.LessThanToken &&
        op <= ts.SyntaxKind.CaretToken &&
        op !== ts.SyntaxKind.InstanceOfKeyword &&
        op !== ts.SyntaxKind.InKeyword);
    return pureOp && pureKeyExpr(lowerer, expr.left) && pureKeyExpr(lowerer, expr.right);
  }
  if (ts.isConditionalExpression(expr)) {
    return (
      pureKeyExpr(lowerer, expr.condition) &&
      pureKeyExpr(lowerer, expr.whenTrue) &&
      pureKeyExpr(lowerer, expr.whenFalse)
    );
  }
  if (ts.isTemplateExpression(expr))
    return expr.templateSpans.nodes.every((s) => pureKeyExpr(lowerer, s.expression));
  return false;
}

/** Whether expr reads no state that evaluating other code could change:
 * literals, `const` bindings, and unary operators over those. */
function constantInitializer(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr))
    return constantInitializer(lowerer, expr.expression);
  if (ts.isAsExpression(expr) || ts.isTypeAssertion(expr))
    return constantInitializer(lowerer, expr.expression);
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) return true;
  if (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (
    ts.isPrefixUnaryExpression(expr) &&
    (expr.operator === ts.SyntaxKind.MinusToken ||
      expr.operator === ts.SyntaxKind.PlusToken ||
      expr.operator === ts.SyntaxKind.ExclamationToken ||
      expr.operator === ts.SyntaxKind.TildeToken)
  )
    return constantInitializer(lowerer, expr.operand);
  if (ts.isIdentifier(expr)) {
    const decls = lowerer.checker.getSymbolAtLocation(expr)?.declarations ?? [];
    return (
      decls.length > 0 &&
      decls.every(
        (d) =>
          ts.isVariableDeclaration(d) &&
          ts.isVariableDeclarationList(d.parent) &&
          (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) !== 0,
      )
    );
  }
  return false;
}

/** The decimal text of a bigint literal property name. JavaScript converts a
 * BigInt key with ToPropertyKey (ToString), and the literal's value is exact:
 * numeric separators are not part of it and BigInt reads hex, octal and
 * binary text, so `{ 0x10n: v }` stores "16". */
function bigintKeyText(text: string): string {
  const digits = text.endsWith("n") ? text.slice(0, -1) : text;
  return BigInt(digits.replaceAll("_", "")).toString();
}

/** The property key a literal name denotes (JS's ToPropertyKey): an
 * identifier or string literal as written, a numeric literal canonically,
 * and a bigint literal by its decimal text (the checker names that property
 * `0n`; Node stores `"0"`). Null for a key this function does not spell. */
function propertyKeyText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  if (ts.isBigIntLiteral(name)) return bigintKeyText(name.text);
  return null;
}

/** A property's field name: identifier/string-literal keys directly,
 * foldable computed keys through literalComputedKey (the syntax pass
 * fenced everything else). */
function propNameText(lowerer: Lowerer, name: ts.PropertyName): string {
  if (ts.isComputedPropertyName(name)) {
    const k = literalComputedKey(lowerer, name);
    if (k === null)
      throw new InternalCompilerError("lowerer bug: unfoldable computed key past the fence");
    return k;
  }
  const text = propertyKeyText(name);
  if (text !== null) return text;
  throw new InternalCompilerError(
    `lowerer bug: '${ts.SyntaxKind[name.kind]}' property name past the fence`,
  );
}

/** The name an anonymous function or a method takes from its property key
 * (NamedEvaluation): an identifier, string or numeric key, or a computed
 * key that folds to one string. Null for other keys. */
function propertyFunctionName(lowerer: Lowerer, name: ts.PropertyName): string | null {
  if (ts.isComputedPropertyName(name)) {
    const literal = literalComputedKey(lowerer, name);
    if (literal !== null) return literal;
    // A symbol key names the function `[description]`.
    let key = name.expression;
    while (ts.isParenthesizedExpression(key)) key = key.expression;
    const symbol = classSymbolKeyOf(lowerer, key);
    if (symbol) return `[${symbolFieldDisplayName(symbol.fieldName).slice("Symbol(".length, -1)}]`;
    const wellKnown = ts.isPropertyAccessExpression(key)
      ? lowerer.stdlibGlobalMember(key, "Symbol")
      : null;
    return wellKnown ? `[Symbol.${wellKnown}]` : null;
  }
  const text = propertyKeyText(name);
  if (text !== null) return text;
  return null;
}

/** `{ __proto__: value }` (B.3.1): sets the literal's prototype when the
 * value is an object, a function or null, and does nothing for any other
 * primitive — unlike Object.setPrototypeOf, which throws. Interned once. */
function protoLiteralHelper(lowerer: Lowerer, loc: SrcLoc): string {
  const key = "%dyn.protoLiteral";
  const existing = lowerer.builtinCallableValueFns.get(key);
  if (existing !== undefined) return existing;
  const name = keyedHelperName(lowerer, key, "proto");
  lowerer.builtinCallableValueFns.set(key, name);
  const value = (): IrExpr => varRef("value.0", DYN, loc);
  type PrimitiveTest = "string" | "number" | "boolean" | "undefined" | "symbol" | "bigint";
  const test = (kind: PrimitiveTest): IrExpr => ({
    kind: "dynTest",
    test: kind,
    value: value(),
    type: BOOL,
    loc,
  });
  let primitive: IrExpr = test("string");
  for (const kind of ["number", "boolean", "undefined", "symbol", "bigint"] as PrimitiveTest[])
    primitive = { kind: "logical", op: "||", left: primitive, right: test(kind), type: BOOL, loc };
  lowerer.liftedFns.push({
    name,
    params: [
      { localId: "object.0", name: "object", type: DYN },
      { localId: "value.0", name: "value", type: DYN },
    ],
    returnType: VOID,
    locals: [
      { id: "object.0", name: "object", type: DYN, mutable: false },
      { id: "value.0", name: "value", type: DYN, mutable: false },
    ],
    body: [
      {
        kind: "if",
        cond: { kind: "unary", op: "!", operand: primitive, type: BOOL, loc },
        then: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.setPrototype",
              args: [varRef("object.0", DYN, loc), value()],
              type: DYN,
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
  });
  return name;
}

/** A Proxy handler literal contextually typed by the standard library's
 * ProxyHandler: its trap parameters receive the live target, key, value and
 * receiver, so they stay checked-dynamic instead of taking the contextual
 * record and symbol types (which would copy a record target or box an
 * unboxable string|symbol closure signature). Called before the literal
 * lowers, from either the construction site or the binding's initializer. */
export function markProxyHandlerCallbacks(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
): void {
  const contextual = lowerer.checker.getContextualType(expr);
  const symbol = contextual?.getSymbol();
  if (symbol === undefined || ts.symbolName(symbol) !== "ProxyHandler") return;
  if (!lowerer.isStdlibSymbol(symbol)) return;
  for (const prop of expr.properties.nodes) {
    const callback = ts.isMethodDeclaration(prop)
      ? prop
      : ts.isPropertyAssignment(prop) &&
          (ts.isFunctionExpression(prop.initializer) || ts.isArrowFunction(prop.initializer))
        ? prop.initializer
        : null;
    if (!callback) continue;
    if (!callback.type) lowerer.runtimeOptionalFunctionReturns.set(callback, DYN);
    for (const param of callback.parameters.nodes) {
      if (ts.isIdentifier(param.name) && !param.type && !param.dotDotDotToken)
        lowerer.checkedCallbackParams.add(param);
    }
  }
}

/** The runtime-keyed JS object literal (a computed key that doesn't fold):
 * builds a dyn object member-by-member. Keys evaluate before their values,
 * properties in source order — JS's object-literal evaluation exactly.
 * Identifier/string keys are compile-time strings; numeric keys take
 * their canonical number string (`{ 0x10: v }` stores "16" — JS's
 * ToPropertyKey); computed keys evaluate and pass through ToString (the
 * dyn's String() for dyn operands — `{ [field]: v }` where field is a
 * checked-dynamic param). Values convert through the usual dyn boundary
 * (dynFrom's domain, functions box); a value with no dyn representation
 * fences per property. Spreads create own data properties in source order;
 * accessors retain their captured getter and setter closures. */
export function lowerDynObjectLiteral(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  boxValue?: (node: ts.Expression, value: IrExpr) => IrExpr,
  conditionalArms = false,
  /** The literal is the dynamic object of a checked-identity view: its
   * array and object members are built at their declared types and held by
   * reference (view-literals.ts). */
  declaredMembers = false,
): IrExpr {
  markProxyHandlerCallbacks(lowerer, expr);
  const loc = locOf(expr);
  let fields: { key: IrExpr; value: IrExpr }[] = [];
  let acc: IrExpr | null = null;
  let hasAccessors = false;
  /** The literal carries a `__proto__` property, so its [[Prototype]] is the
   * one the literal installs and may have a setter for a key a later field
   * names. */
  let hasPrototype = false;
  const flushFields = (): void => {
    if (fields.length === 0) return;
    // Object literal PropertyDefinitionEvaluation defines its data properties
    // (CreateDataPropertyOrThrow), never assigns them ([[Set]]), so a setter
    // or a non-writable inherited data property the literal's own prototype
    // installs must not see these fields. Once a prototype or an accessor is
    // in play, buffered fields are defined; without either, the plain chunk
    // assignment is the same thing and one call cheaper.
    if (hasAccessors || hasPrototype) {
      for (const field of fields) {
        const descriptor: IrExpr = {
          kind: "dynObjLit",
          type: DYN,
          loc,
          fields: [
            { key: { kind: "strLit", value: "value", type: STRING, loc }, value: field.value },
            ...["writable", "enumerable", "configurable"].map((name) => ({
              key: strLit(name, loc),
              value: {
                kind: "dynFrom",
                value: { kind: "boolLit", value: true, type: BOOL, loc },
                type: DYN,
                loc,
              } as IrExpr,
            })),
          ],
        };
        acc = {
          kind: "libCall",
          fn: "dyn.defineProperty",
          args: [acc!, lowerer.coerceToExpected(field.key, DYN), descriptor],
          type: DYN,
          loc,
        };
      }
      fields = [];
      return;
    }
    const chunk: IrExpr = { kind: "dynObjLit", fields, type: DYN, loc };
    acc =
      acc === null
        ? chunk
        : { kind: "libCall", fn: "dyn.assign", args: [acc, chunk], type: DYN, loc };
    fields = [];
  };
  for (const prop of expr.properties.nodes) {
    if (
      ts.isPropertyAssignment(prop) &&
      !ts.isComputedPropertyName(prop.name) &&
      prop.name.text === "__proto__"
    ) {
      flushFields();
      hasPrototype = true;
      acc ??= { kind: "dynObjLit", fields: [], type: DYN, loc };
      const value = lowerer.lowerExprExpecting(prop.initializer, DYN);
      // B.3.1: a null value sets the prototype; an object or function does
      // too, through the guarded helper (scr_dyn_set_prototype throws for
      // primitives, where B.3.1 silently ignores the value).
      if (prop.initializer.kind === ts.SyntaxKind.NullKeyword) {
        acc = {
          kind: "libCall",
          fn: "dyn.setPrototype",
          args: [acc, value],
          type: DYN,
          loc: locOf(prop),
        };
        continue;
      }
      const local = lowerer.declareHiddenLocal("%protoLiteral", DYN);
      const object: IrExpr = { kind: "varRef", localId: local.id, type: DYN, loc };
      acc = {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: local.id, init: acc, loc },
          {
            kind: "exprStmt",
            expr: {
              kind: "call",
              callee: protoLiteralHelper(lowerer, loc),
              args: [object, value],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        result: object,
        type: DYN,
        loc,
      };
      continue;
    }
    if (ts.isSpreadAssignment(prop)) {
      flushFields();
      const builtin = lowerer.builtinNamespaceModuleOf(prop.expression);
      const raw =
        builtin === "path" || builtin === "path/posix" || builtin === "path/win32"
          ? pathModuleSpreadSource(
              lowerer,
              builtin === "path" ? "path/posix" : builtin,
              isNamespaceImport(lowerer, prop.expression),
              locOf(prop),
            )
          : !boxValue &&
              (conditionalArms || narrowedFalsyAndSpread(lowerer, prop.expression)) &&
              (conditionalSpreadOf(prop.expression) !== null ||
                andSpreadOf(lowerer, prop.expression) !== null ||
                conditionalTreeSpread(prop.expression))
            ? lowerConditionalDynSource(lowerer, prop.expression)
            : isJsSourceFile(ts.getSourceFileOfNode(expr))
              ? lowerer.lowerExprExpecting(prop.expression, DYN)
              : lowerer.lowerExpr(prop.expression);
      fenceSymbolFieldCopy(lowerer, prop.expression, raw.type);
      // `{ ...console }` copies console's own keys. Console is a native
      // handle, which holds no data properties for the copy below to read,
      // so the spread names the keys (console-records.ts).
      const source = isConsoleObjectRead(raw)
        ? consoleOwnKeysObject(raw, locOf(prop))
        : boxValue
          ? boxValue(prop.expression, raw)
          : lowerer.coerceToExpected(raw, DYN);
      if (source.type.kind !== "dyn") {
        lowerer.unsupported(
          "SC1101",
          prop.expression,
          `spreading '${lowerer.fmt(source.type)}' into a checked-dynamic object literal`,
        );
      }
      acc ??= { kind: "dynObjLit", fields: [], type: DYN, loc };
      acc = {
        kind: "libCall",
        fn: "dyn.copyDataProperties",
        args: [acc, source],
        type: DYN,
        loc: locOf(prop),
      };
      continue;
    }
    const name = prop.name;
    let key: IrExpr;
    if (ts.isComputedPropertyName(name)) {
      const folded = literalComputedKey(lowerer, name);
      if (folded !== null) {
        key = { kind: "strLit", value: folded, type: STRING, loc: locOf(name) };
      } else {
        let k = lowerer.lowerExpr(name.expression);
        if (k.type.kind === "union" && lowerer.dynConvertible(k.type))
          k = lowerer.coerceToExpected(k, DYN);
        if (k.type.kind === "symbol") k = lowerer.coerceToExpected(k, DYN);
        else if (k.type.kind === "dyn")
          k = { kind: "libCall", fn: "dyn.propertyKey", args: [k], type: DYN, loc: locOf(name) };
        else if (k.type.kind === "f64" || k.type.kind === "bool") {
          k = { kind: "toString", operand: k, type: STRING, loc: locOf(name) };
        }
        if (k.type.kind !== "string" && k.type.kind !== "dyn") {
          lowerer.unsupported(
            "SC1090",
            name,
            `'${lowerer.fmt(k.type)}'-typed computed property keys (string, number, boolean, and unknown keys stringify)`,
          );
        }
        key = k;
      }
    } else if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
      key = { kind: "strLit", value: name.text, type: STRING, loc: locOf(name) };
    } else if (ts.isNumericLiteral(name)) {
      key = { kind: "strLit", value: String(Number(name.text)), type: STRING, loc: locOf(name) };
    } else if (ts.isBigIntLiteral(name)) {
      key = { kind: "strLit", value: bigintKeyText(name.text), type: STRING, loc: locOf(name) };
    } else {
      lowerer.unsupported("SC1090", prop, "non-identifier property names");
    }
    if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
      flushFields();
      hasAccessors = true;
      acc ??= { kind: "dynObjLit", fields: [], type: DYN, loc };
      const fn = lowerer.lowerLambda(prop, true);
      const descriptor: IrExpr = {
        kind: "dynObjLit",
        type: DYN,
        loc: locOf(prop),
        fields: [
          {
            key: {
              kind: "strLit",
              value: ts.isGetAccessorDeclaration(prop) ? "get" : "set",
              type: STRING,
              loc,
            },
            value: lowerer.coerceToExpected(fn, DYN),
          },
          ...["enumerable", "configurable"].map((name) => ({
            key: strLit(name, loc),
            value: {
              kind: "dynFrom",
              value: { kind: "boolLit", value: true, type: BOOL, loc },
              type: DYN,
              loc,
            } as IrExpr,
          })),
        ],
      };
      acc = {
        kind: "libCall",
        fn: "dyn.defineProperty",
        args: [acc, lowerer.coerceToExpected(key, DYN), descriptor],
        type: DYN,
        loc,
      };
      continue;
    }
    const valueExpr: ts.Node = ts.isMethodDeclaration(prop)
      ? prop
      : ts.isShorthandPropertyAssignment(prop)
        ? (prop.name as ts.Identifier)
        : prop.initializer;
    // Lambda values that fail to lower become trap closures (the
    // per-call fence granularity — fenceClosureProbe) so the object
    // still builds; everything else keeps the per-property fence below.
    let raw: IrExpr;
    const propDiagsBefore = lowerer.diags.length;
    try {
      const declared =
        declaredMembers && ts.isPropertyAssignment(prop)
          ? lowerDeclaredMemberLiteral(lowerer, prop.initializer)
          : null;
      const lowerValue = (): IrExpr =>
        declared !== null
          ? declared
          : ts.isMethodDeclaration(prop)
            ? lowerer.lowerLambda(prop, true)
            : ts.isShorthandPropertyAssignment(prop) && shorthandBuiltinValue(lowerer, prop)
              ? shorthandBuiltinValue(lowerer, prop)!
              : !boxValue &&
                  (ts.isObjectLiteralExpression(valueExpr) ||
                    (ts.isArrayLiteralExpression(valueExpr) &&
                      // An empty literal takes whatever the object's users
                      // store into it (`{ [kChildren]: [] }`), so it is a
                      // checked-dynamic array rather than its `never[]` layout.
                      (valueExpr.elements.nodes.length === 0 ||
                        holdsEvolvingArray(lowerer, valueExpr) ||
                        lowerer.untypedLiteralContext(valueExpr))))
                ? lowerer.lowerExprExpecting(valueExpr, DYN)
                : lowerer.lowerExpr(valueExpr as ts.Expression);
      raw = fenceClosureProbe(lowerer, valueExpr, undefined, lowerValue) ?? lowerValue();
    } catch (err) {
      // A PURE member read a JS file cannot lower (a namespace object
      // in an export aggregate): the slot takes a boxed fence closure —
      // the diagnostics defer to the runtime-fence ledger, the object
      // builds, and only USING the member stops the run. A TypeScript
      // source keeps the compile-time refusal: the closure would answer
      // typeof "function" and undefined members where Node reads the
      // value.
      const pureMember = ts.isIdentifier(valueExpr) && isJsSourceFile(ts.getSourceFileOfNode(prop));
      if (!(err instanceof PoisonError) || !pureMember) throw err;
      const fence = lowerer.deferToRuntimeFence(propDiagsBefore, prop, {
        kind: "closure",
        name: () => lowerer.closureName(loc, "_dynfence"),
        returnType: VOID,
        type: { kind: "func", params: [], ret: VOID },
      });
      if (!fence) throw err;
      raw = fence;
    }
    let v = boxValue
      ? boxValue(valueExpr as ts.Expression, raw)
      : lowerer.coerceToExpected(raw, DYN);
    // A function that boxes into a property takes its name as Node gives
    // it: a function read by name keeps that name (`{ f }`, `{ k: f }`),
    // and an anonymous function or a method takes the property's name
    // (`{ g: function () {} }`, `{ m() {} }`).
    if (
      !boxValue &&
      v.kind === "dynFrom" &&
      v.value.type.kind === "func" &&
      v.fnName === undefined
    ) {
      let anonymous: ts.Node = valueExpr;
      while (ts.isParenthesizedExpression(anonymous)) anonymous = anonymous.expression;
      const name =
        ts.isMethodDeclaration(prop) ||
        ((ts.isFunctionExpression(anonymous) || ts.isArrowFunction(anonymous)) &&
          !(ts.isFunctionExpression(anonymous) && anonymous.name))
          ? propertyFunctionName(lowerer, prop.name!)
          : jsFuncNameOf(valueExpr, lowerer);
      if (name !== null) v = { ...v, fnName: name };
    }
    // A JS object's array-valued properties retain the same source array.
    // Repeated references must compare equal and mutations remain shared.
    if (
      !boxValue &&
      isJsSourceFile(ts.getSourceFileOfNode(prop)) &&
      v.kind === "dynFrom" &&
      v.value.type.kind === "array"
    ) {
      v = { ...v, liveRef: true };
    }
    if (v.type.kind !== "dyn") {
      const convDiagsBefore = lowerer.diags.length;
      try {
        lowerer.unsupported(
          "SC1101",
          valueExpr,
          `holding '${lowerer.fmt(v.type)}' values in a runtime-keyed (computed-key) object literal`,
        );
      } catch (err) {
        // An unrepresentable member gets the same call-time fence as an
        // unlowerable member: a boxed closure fails only when called.
        // Probe mode and ICEs keep the poison.
        if (!(err instanceof PoisonError)) throw err;
        const fence = lowerer.deferToRuntimeFence(convDiagsBefore, prop, {
          kind: "closure",
          name: () => lowerer.closureName(loc, "_dynfence"),
          returnType: VOID,
          type: { kind: "func", params: [], ret: VOID },
        });
        if (!fence) throw err;
        v = lowerer.coerceToExpected(fence, DYN);
      }
    }
    fields.push({ key, value: v });
  }
  flushFields();
  if (acc !== null) return acc;
  return { kind: "dynObjLit", fields: [], type: DYN, loc };
}

/** Spreading a source whose shape carries accessor slots: Node's copy
 * invokes each getter exactly once in insertion order — even for keys a
 * later contributor overrides — while the field-copy desugar assumes pure
 * reads it may drop or reorder. Getter-call counts would diverge from Node
 * without a diagnostic, so accessor-carrying sources fence by name. */
function fenceAccessorSpreadSource(
  lowerer: Lowerer,
  prop: ts.Node,
  srcShape: IrRecordShape | undefined,
): void {
  if (srcShape && srcShape.fields.some((f) => f.name === PERF_ENTRY_MARKER)) {
    lowerer.unsupported(
      "SC1090",
      prop,
      "object spread over performance entries (Node keeps their fields as prototype getters, so own-key walks see none; read the fields or call toJSON())",
    );
  }
  if (srcShape && srcShape.fields.some((f) => f.name === X509_PUBLIC_KEY_FIELD)) {
    lowerer.unsupported(
      "SC1090",
      prop,
      "object spread over X509Certificate values (Node keeps their fields as prototype getters, so own-key walks see none; read the fields)",
    );
  }
  if (srcShape && shapeHasAccessorSlots(srcShape)) {
    lowerer.unsupported(
      "SC1090",
      prop,
      "object spread of sources carrying get/set accessor properties (Node invokes each getter once during the copy — the field-copy desugar cannot model the calls; bind the reads to consts first)",
    );
  }
}

/** Only definitely present later records replace earlier defaults. A
 * callback binding may store undefined despite its checker annotation. */
function laterSpreadType(lowerer: Lowerer, expr: ts.Expression): IrType | null {
  const source = spreadSourceNode(lowerer, expr);
  if (ts.isIdentifier(source)) return lowerer.lowerExpr(source).type;
  return lowerer.mapTypeOf(lowerer.typeOf(source));
}
/** The JS trap-closure fallback for FUNCTION-VALUED object properties: a
 * lambda whose body fails to lower inside a JS object literal becomes a
 * closure of the field's exact func type whose body is the runtime fence —
 * the object still BUILDS (commander's `_outputConfiguration` table: the
 * driven writeOut/writeErr entries work; an unloweraable color probe traps
 * only if something CALLS it). The failed lambda's diagnostics move to the
 * runtime-fence inventory, exactly like a fenced JS statement. Null when
 * the fallback does not apply (not a JS file, not a lambda, no func slot)
 * — the caller lowers normally. ICEs (SC9001) never convert. */
function fenceClosureProbe(
  lowerer: Lowerer,
  node: ts.Node,
  slotType: IrType | undefined,
  attempt: () => IrExpr,
): IrExpr | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(node))) return null;
  let inner: ts.Node = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  if (
    !ts.isArrowFunction(inner) &&
    !ts.isFunctionExpression(inner) &&
    !ts.isMethodDeclaration(inner)
  ) {
    return null;
  }
  // The trap's ABI: the field's func slot when one exists; otherwise (the
  // dyn-object literal path — the value boxes into dyn) the all-dyn
  // signature of the lambda's own arity, which canBoxFuncIntoDyn always
  // admits.
  const fieldType: IrType & { kind: "func" } =
    slotType !== undefined && slotType.kind === "func"
      ? slotType
      : { kind: "func", params: inner.parameters.nodes.map(() => DYN), ret: DYN };
  if (slotType !== undefined && slotType.kind !== "func") return null;
  const diagsBefore = lowerer.diags.length;
  try {
    return attempt();
  } catch (e) {
    if (!(e instanceof PoisonError)) throw e;
    const params = fieldType.params.map((t, i) => ({ localId: `p.${i}`, name: `p${i}`, type: t }));
    const fence = lowerer.deferToRuntimeFence(diagsBefore, node, {
      kind: "closure",
      name: () => `%fence.fn.${lowerer.liftedFns.length}`,
      params,
      returnType: fieldType.ret,
      paramsMutable: true,
      type: fieldType,
      fallback: { code: "SC1090", message: "this function's body has no static lowering" },
      bareMessage: true,
      allowDiagSink: true,
    });
    if (!fence) throw e;
    return fence;
  }
}

/** The union arm an object LITERAL inhabits when its fields must widen
 * PER FIELD into exactly one record arm — the reducer-action pattern
 * (`{ kind: "a", parsed: 1 }` into `{ kind: "a"; parsed: number | null }
 * | { kind: "b" }`). The IR shapes erased the literal types tsc
 * discriminated on, so the probe runs against the contextual union's
 * CHECKER members: every literal field must exist on the member
 * (excess-property freshness — tsc already enforced it), every arm field
 * missing from the literal must be optional-flavored (an undefined-armed
 * union, or a dyn slot — the absent-completion rule), and each present
 * field's TypeScript type must fit the member's field type — literal against
 * literal decides by VALUE (the discriminant), everything else through the
 * checker. The chosen arm then directs construction of nested literals;
 * probing their inferred IR layout too early can reject the right arm and
 * select a smaller unrelated record that drops fields. Exactly ONE fitting arm
 * answers it; zero or several answer null and the caller keeps its
 * fences. A spread uses the checker's resulting properties so overridden
 * discriminants and narrowed recursive source arms keep their identity.
 * Accessors, methods, and unfoldable computed keys keep their own paths. */
function literalUnionArmOf(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  tsType: ts.Type,
  recordArms: (IrType & { kind: "record" })[],
): (IrType & { kind: "record" }) | null {
  if (!tsType.isUnionType()) return null;
  const props: { name: string; type: ts.Type }[] = [];
  let hasSpread = false;
  for (const p of expr.properties.nodes) {
    if (ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name)) {
      props.push({ name: propNameText(lowerer, p.name), type: lowerer.typeOf(p.initializer) });
    } else if (ts.isShorthandPropertyAssignment(p) && ts.isIdentifier(p.name)) {
      props.push({ name: p.name.text, type: lowerer.typeOf(p.name) });
    } else if (ts.isSpreadAssignment(p)) {
      hasSpread = true;
    } else {
      return null;
    }
  }
  if (hasSpread) {
    const own = lowerer.typeOf(expr);
    // Conditional/union spreads need runtime selection, not one guessed arm.
    if (own.isUnionType()) return null;
    props.length = 0;
    for (const property of lowerer.checker.getPropertiesOfType(own)) {
      props.push({
        name: ts.symbolName(property),
        type: lowerer.checker.getTypeOfSymbol(property),
      });
    }
  }
  /** Cheap literal discriminants avoid checker traffic for unrelated arms.
   * Compound types need the checker's semantic assignability, including
   * recursive unions, never intersections, and contextual empty arrays. */
  const fits = (litT: ts.Type, ftT: ts.Type): boolean => {
    if (ftT.isStringLiteralType()) return litT.isStringLiteralType() && litT.value === ftT.value;
    if (ftT.isNumberLiteralType()) return litT.isNumberLiteralType() && litT.value === ftT.value;
    if (ftT.flags & ts.TypeFlags.BooleanLiteral) {
      return (
        (litT.flags & ts.TypeFlags.BooleanLiteral) !== 0 &&
        lowerer.checker.typeToString(litT) === lowerer.checker.typeToString(ftT)
      );
    }
    if (ftT.flags & ts.TypeFlags.Null) return (litT.flags & ts.TypeFlags.Null) !== 0;
    if (ftT.flags & ts.TypeFlags.Undefined) return (litT.flags & ts.TypeFlags.Undefined) !== 0;
    return lowerer.checker.isTypeAssignableTo(litT, ftT);
  };
  const armShapeIds = new Set(recordArms.map((a) => a.shapeId));
  const candidates = new Set<string>();
  for (const member of ts.constituentTypes(tsType)) {
    const mMapped = lowerer.mapTypeOf(member);
    if (
      mMapped?.kind !== "record" ||
      !armShapeIds.has(mMapped.shapeId) ||
      candidates.has(mMapped.shapeId)
    )
      continue;
    const shape = lowerer.shapes.get(mMapped.shapeId);
    if (!shape || shape.tuple || shape.indexValue) continue;
    // Excess-property freshness: every literal field must exist on the
    // member (tsc rejected the others for a fresh literal).
    if (!props.every((p) => lowerer.checker.getPropertyOfType(member, p.name) !== undefined))
      continue;
    // Arm fields the literal leaves unset must be optional-flavored (the
    // absent-completion rule: an undefined-armed union or a dyn slot).
    const names = new Set(props.map((p) => p.name));
    const absentOk = shape.fields.every((f) => {
      if (names.has(f.name)) return true;
      if (f.type.kind === "dyn") return true;
      if (f.type.kind !== "union") return false;
      return lowerer.unions.get(f.type.unionId)?.arms.some((a) => a.kind === "undefinedT") ?? false;
    });
    if (!absentOk) continue;
    const fieldsFit = props.every((p) => {
      const sym = lowerer.checker.getPropertyOfType(member, p.name);
      if (!sym) return false;
      return fits(p.type, lowerer.checker.getTypeOfSymbol(sym));
    });
    if (fieldsFit) candidates.add(mMapped.shapeId);
  }
  if (candidates.size !== 1) return null;
  const [only] = [...candidates];
  return recordArms.find((a) => a.shapeId === only) ?? null;
}

/** Scalar kinds: a value of one of these is a primitive (or a unit), so it
 * carries no properties and cannot hold a key a literal writes. */
const SCALAR_ARM_KINDS: ReadonlySet<IrType["kind"]> = new Set([
  "string",
  "f64",
  "bool",
  "bigint",
  "symbol",
  "nullT",
  "undefinedT",
  "void",
]);

/** The keys a fresh object literal writes, or null when the literal is not
 * a plain property list (a spread, method, accessor or computed name) or a
 * written value may be undefined, any or unknown: the union reads those as
 * the key left out (the `7034-optional-field-union-routes` case). */
export function literalWrittenKeys(
  lowerer: Lowerer,
  literal: ts.ObjectLiteralExpression,
): Set<string> | null {
  const keys = new Set<string>();
  const mayBeAbsent = (value: ts.Expression): boolean => {
    const t = lowerer.typeOf(value);
    if ((t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
    if ((t.flags & ts.TypeFlags.Undefined) !== 0) return true;
    return (
      t.isUnionType() &&
      ts
        .constituentTypes(t)
        .some(
          (part) =>
            (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0,
        )
    );
  };
  for (const prop of literal.properties.nodes) {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return null;
    if (ts.isComputedPropertyName(prop.name)) return null;
    const name = propNameText(lowerer, prop.name);
    // `__proto__: v` sets the prototype, not an own key.
    if (name === "__proto__") return null;
    const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
    if (mayBeAbsent(value)) return null;
    keys.add(name);
  }
  return keys.size > 0 ? keys : null;
}

/** The record arm of `def` whose field names are exactly the keys a fresh
 * literal writes, when no other arm may hold those keys. Another record arm
 * that names one of them (or carries an index signature), or an arm of a
 * kind that could hold them, makes the value ambiguous. Only scalars and
 * records missing every written key are ruled out. Null when no single arm
 * is the literal's. */
export function writtenKeysArm(
  lowerer: Lowerer,
  def: IrUnionDef,
  keys: ReadonlySet<string> | null,
): (IrType & { kind: "record" }) | null {
  if (keys === null || keys.size === 0) return null;
  let chosen: (IrType & { kind: "record" }) | null = null;
  for (const arm of def.arms) {
    if (arm.kind === "record") {
      const shape = lowerer.shapes.get(arm.shapeId);
      if (!shape || shape.tuple || shapeHasAccessorSlots(shape) || shape.indexValue) return null;
      const names = shape.fields.map((f) => f.name);
      const exact = names.length === keys.size && [...keys].every((k) => names.includes(k));
      if (!exact) {
        // A record that declares a written key may hold the literal; one
        // that declares none of them cannot.
        if ([...keys].some((k) => names.includes(k))) return null;
        continue;
      }
      if (chosen !== null) return null; // several arms name exactly these keys
      chosen = arm;
      continue;
    }
    if (!SCALAR_ARM_KINDS.has(arm.kind)) return null;
  }
  return chosen;
}

/** The arm keeps the field types the checker context names for the keys it declares. An assertion
 * can name a different type for a written key (`{ v: { a, b } } as { v?: Other }`): the literal
 * converts at the arm's layout only when the two agree, and the assertion's own conversion keeps
 * the rest. */
export function armKeepsContextFieldTypes(
  lowerer: Lowerer,
  arm: IrType & { kind: "record" },
  contextual: IrType | null,
): boolean {
  if (!contextual || contextual.kind !== "record") return true;
  const armShape = lowerer.shapes.get(arm.shapeId);
  const contextShape = lowerer.shapes.get(contextual.shapeId);
  if (!armShape || !contextShape) return true;
  for (const field of armShape.fields) {
    const match = contextShape.fields.find((other) => other.name === field.name);
    if (match && !typeEquals(match.type, field.type)) return false;
  }
  return true;
}

/** Every value the literal writes is already assignable to the field the
 * checker context names for that key, so building at the arm's layout
 * converts each value the way the context does. An assertion can be what
 * makes a value fit (`{ v: unionValue } as { v?: R }`, comparable to `R` but
 * not assignable to it): the arm's layout then converts the value without
 * the assertion's checked conversion and refuses it (SC2002/SC2003). */
export function writtenValuesFitContext(
  lowerer: Lowerer,
  literal: ts.ObjectLiteralExpression,
  contextual: ts.Type | undefined,
): boolean {
  if (contextual === undefined) return true;
  for (const prop of literal.properties.nodes) {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return false;
    if (ts.isComputedPropertyName(prop.name)) return false;
    const field = lowerer.checker.getPropertyOfType(contextual, propNameText(lowerer, prop.name));
    if (!field) continue;
    const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
    if (
      !lowerer.checker.isTypeAssignableTo(
        lowerer.typeOf(value),
        lowerer.checker.getTypeOfSymbol(field),
      )
    )
      return false;
  }
  return true;
}

/** `{ ...unknownValue }` into a pure index-signature record (headers
 * forwarded from an untyped parameter): Node copies the source's own
 * enumerable keys in order, and spreads nothing for null, undefined,
 * numbers and booleans. An object source converts through the checked
 * extraction into the target's own shape, which keeps its keys and order
 * and checks each value against the slot type (a value outside it throws
 * the catchable TypeError of every unknown-to-typed conversion). A string
 * source takes the same extraction, which rejects it, rather than
 * silently dropping the characters Node would spread. Null for other
 * sources and targets. */
function dynIndexSpreadSource(
  lowerer: Lowerer,
  source: IrExpr,
  target: IrType,
  loc: SrcLoc,
): IrExpr | null {
  if (source.type.kind !== "dyn" || target.kind !== "record") return null;
  const shape = lowerer.shapes.get(target.shapeId);
  if (!shape?.indexValue || shape.fields.length > 0 || shape.tuple) return null;
  if (
    !canDynCheckTo(
      target,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    return null;
  const local = lowerer.declareHiddenLocal("%dynSpread", DYN);
  const ref = varRef(local.id, DYN, loc);
  const test = (kind: "object" | "string" | "nullish"): IrExpr => ({
    kind: "dynTest",
    test: kind,
    value: ref,
    type: BOOL,
    loc,
  });
  const extract: IrExpr = { kind: "dynCheck", value: ref, type: target, loc };
  const empty: IrExpr = { kind: "recordLit", fields: [], type: target, loc };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: source, loc }],
    result: {
      kind: "ternary",
      cond: test("nullish"),
      then: empty,
      else_: {
        kind: "ternary",
        cond: {
          kind: "logical",
          op: "||",
          left: test("object"),
          right: test("string"),
          type: BOOL,
          loc,
        },
        then: extract,
        else_: empty,
        type: target,
        loc,
      },
      type: target,
      loc,
    },
    type: target,
    loc,
  };
}

/** A spread source that may hold a declared record or nothing
 * (`Row | undefined`, from `Array.prototype.find` and the like): the merge
 * helper takes the union itself and writes the record's keys only when the
 * value holds the record, so CopyDataProperties' nullish rule holds without
 * a value of `Row`'s shape built from no fields. Null for a record arm with
 * no declared field (an empty record of that shape IS such a value, and
 * lowerOptionalIndexSpreadSource builds it) and for every other source. */
function optionalRecordSpreadSource(
  lowerer: Lowerer,
  source: IrExpr,
): {
  value: IrExpr;
  shapeId: string;
  unionId: string;
  recordTag: number;
  undefinedTag: number;
} | null {
  if (source.type.kind !== "union") return null;
  const def = lowerer.unions.get(source.type.unionId);
  if (!def || def.arms.length !== 2) return null;
  const undefinedTag = def.arms.findIndex((arm) => arm.kind === "undefinedT");
  const recordTag = def.arms.findIndex((arm) => arm.kind === "record");
  if (undefinedTag < 0 || recordTag < 0) return null;
  const recordType = def.arms[recordTag]!;
  if (recordType.kind !== "record") return null;
  const recordShape = lowerer.shapes.get(recordType.shapeId);
  if (recordShape === undefined || recordShape.tuple || recordShape.fields.length === 0)
    return null;
  return {
    value: source,
    shapeId: recordType.shapeId,
    unionId: source.type.unionId,
    recordTag,
    undefinedTag,
  };
}

/** Object spread treats nullish sources as empty. Preserve evaluation once,
 * then turn `Record<K, V> | undefined` into either that record or a fresh
 * empty record of the same represented shape. Only a source shape with no
 * declared field has such an empty value: a record with required fields
 * has none, so that source takes `optionalRecordSpreadSource` instead. */
function lowerOptionalIndexSpreadSource(
  lowerer: Lowerer,
  source: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  if (source.type.kind !== "union") return null;
  const def = lowerer.unions.get(source.type.unionId);
  if (!def || def.arms.length !== 2) return null;
  const undefinedTag = def.arms.findIndex((arm) => arm.kind === "undefinedT");
  const recordTag = def.arms.findIndex((arm) => arm.kind === "record");
  if (undefinedTag < 0 || recordTag < 0) return null;
  const recordType = def.arms[recordTag]!;
  if (recordType.kind !== "record") return null;
  const recordShape = lowerer.shapes.get(recordType.shapeId);
  if (recordShape === undefined || recordShape.tuple || recordShape.fields.length > 0) return null;

  const prefix: IrStmt[] = [];
  let stable = source;
  if (!isSafeToRepeat(source)) {
    const local = lowerer.declareHiddenLocal("%spread", source.type);
    prefix.push({ kind: "varDecl", localId: local.id, init: source, loc });
    stable = varRef(local.id, source.type, loc);
  }
  const selected: IrExpr = {
    kind: "ternary",
    cond: {
      kind: "unionIsTag",
      unionId: source.type.unionId,
      tag: undefinedTag,
      negated: false,
      value: stable,
      type: BOOL,
      loc,
    },
    then: { kind: "recordLit", fields: [], type: recordType, loc },
    else_: {
      kind: "unionNarrow",
      unionId: source.type.unionId,
      tag: recordTag,
      value: stable,
      type: recordType,
      loc,
    },
    type: recordType,
    loc,
  };
  return prefix.length === 0
    ? selected
    : { kind: "seqExpr", stmts: prefix, result: selected, type: recordType, loc };
}

/** The declared type a literal flows into: its contextual type, or for
 * `lit satisfies T` (where the literal is typed by itself) the contextual
 * type of the whole `satisfies` expression. */
function viewContextOf(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  contextual: ts.Type,
): ts.Type {
  let outer: ts.Expression = expr;
  while (ts.isParenthesizedExpression(outer.parent) || ts.isSatisfiesExpression(outer.parent))
    outer = outer.parent;
  if (outer === expr) return contextual;
  return lowerer.checker.getContextualType(outer) ?? contextual;
}

/** Whether `node`, seen through parentheses and a non-null assertion, reads
 * a checked-dynamic dictionary through its string index signature: the key
 * may be missing at run time whatever the checker says the read has. */
function isCheckedDictionaryReadNode(lowerer: Lowerer, node: ts.Node): boolean {
  if (!ts.isExpression(node)) return false;
  const read = withoutParenthesesAssertionsNonNull(node);
  return (
    (ts.isElementAccessExpression(read) || ts.isPropertyAccessExpression(read)) &&
    lowerer.dynIndexSignatureValueRead(read) !== null
  );
}

/** Whether a copied source field may be absent, so a later contributor of the
 * same name cannot make the copy dead. */
function canLackField(lowerer: Lowerer, type: IrType): boolean {
  return type.kind === "union" && lowerer.armTag(type.unionId, UNDEFINED_T) >= 0;
}

/** For every name a contributor of `expr` defines unconditionally, the LAST
 * property index that defines it: `{ ...config, stateDir }` defines `stateDir`
 * after the spread, so the spread's copy of a source field of that name is
 * dead. A source field the later source may lack defines nothing, and a
 * conditional spread defines nothing (its empty arm writes no key).
 *
 * One pass answers every spread of the literal, where a scan of each spread's
 * own suffix answered one spread and re-probed every conditional descriptor
 * after it: quadratic in the literal's properties for one pass, and that times
 * the spreads a union source expands into. It reads the contributors forward
 * from the first spread, the order the suffix scans first read them, because
 * reading a descriptor maps its type and that interning is part of the module
 * a later pass emits. */
function laterDefiningProps(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  layout: SpreadLayoutScope | undefined,
  /** The index of the first spread that asked: the contributors after it are
   * the ones that spread's suffix scan read, and every later spread reads a
   * shorter suffix of the same answers. */
  from: number,
): Map<string, number> {
  const nodes = expr.properties.nodes;
  const definers = new Map<string, number>();
  for (let index = from + 1; index < nodes.length; index++) {
    const later = nodes[index]!;
    spreadLayoutWork.contributorVisits++;
    if (ts.isSpreadAssignment(later)) {
      if (conditionalSpreadOf(later.expression) || andSpreadOf(lowerer, later.expression, layout))
        continue;
      const type = laterSpreadType(lowerer, later.expression);
      if (type?.kind === "record") {
        // A field the later source may lack defines nothing.
        for (const field of lowerer.shapes.get(type.shapeId)?.fields ?? []) {
          spreadLayoutWork.fieldInspections++;
          if (!canLackField(lowerer, field.type)) definers.set(field.name, index);
        }
      }
      continue;
    }
    if (
      later.name &&
      (ts.isIdentifier(later.name) ||
        ts.isStringLiteral(later.name) ||
        ts.isNumericLiteral(later.name) ||
        ts.isBigIntLiteral(later.name) ||
        (ts.isComputedPropertyName(later.name) && literalComputedKey(lowerer, later.name) !== null))
    ) {
      definers.set(propNameText(lowerer, later.name), index);
    }
  }
  return definers;
}

export function lowerObjectLiteral(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  expected?: IrType & { kind: "record" },
  /** Build exactly at `expected` (one arm of a distributed union spread,
   * lowerDistributedUnionSpread): the checker types the literal as the
   * whole union, so its contextual type cannot choose the layout. */
  exact = false,
): IrExpr {
  // A prefix property the distributed conditional spread already evaluated
  // once (spreadOnceBindings, lowerDistributedUnionSpread): the arm builds
  // read the bound value instead of building the literal again. The check
  // sits here as well as in lowerExpr because an arm build can enter this
  // function directly.
  const spreadOnce = lowerer.spreadOnceBindings.get(expr);
  if (spreadOnce !== undefined) return spreadOnce;
  // `{ ...proxy }`: the copy's keys, enumerability and values come from the
  // proxy's traps at run time (a descriptor trap can hide a property the
  // target has), so build a checked-dynamic object and let the spread run
  // CopyDataProperties instead of the typed field-copy desugar.
  if (spreadsProxyIdentity(lowerer, expr)) return lowerDynObjectLiteral(lowerer, expr);
  // The context field sets this literal's conditional-spread probes read.
  // One literal lowers under one set of generic bindings and one registry
  // revision, which is what makes a context (a checker type and the shape it
  // maps to) mean one layout for the whole literal; a generic instance that
  // maps the same checker type elsewhere gets a scope of its own.
  const spreadLayout: SpreadLayoutScope = { contexts: new Map() };
  // Names a later contributor of THIS literal unconditionally defines, each
  // with the last index that defines it (laterDefiningProps). Computed once,
  // when the first spread that needs it asks, and reused by every spread and
  // every arm; the first asking spread has the lowest index (the properties
  // lower in order), so starting there reads the contributors in the order the
  // per-spread suffix scans first read them.
  let laterDefiners: Map<string, number> | null = null;
  const definesAfter = (propIndex: number): Map<string, number> =>
    (laterDefiners ??= laterDefiningProps(lowerer, expr, spreadLayout, propIndex));
  // A bigint literal key (`{ 0n: v }`) is legal JavaScript that TypeScript
  // names `0n`; Node stores the decimal text (`"0"`, `"16"`). The checker's
  // record shape would carry the source spelling, so a JavaScript literal
  // with one builds as a checked-dynamic object and keeps the runtime key
  // Node sees.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some((prop) => prop.name !== undefined && ts.isBigIntLiteral(prop.name))
  ) {
    const built = lowerDynObjectLiteral(lowerer, expr);
    return expected ? lowerer.coerceToExpected(built, expected) : built;
  }
  // `__proto__: v` sets the literal's [[Prototype]] as the literal is built.
  // A record is a native struct with no dynamic prototype slot, so a
  // JavaScript literal that carries one builds as a checked-dynamic object,
  // which models the prototype chain like every other JS object. A bare
  // `__proto__: null` keeps its existing route (both representations model
  // a null prototype, and the checked-dynamic one is the only one anyway).
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some(
      (prop) =>
        ts.isPropertyAssignment(prop) &&
        !ts.isComputedPropertyName(prop.name) &&
        prop.name.text === "__proto__" &&
        prop.initializer.kind !== ts.SyntaxKind.NullKeyword,
    )
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // A spread of an untyped (`any`) source into a typed slot: TypeScript
  // types such a literal `any`, and the copy holds whatever own properties
  // the source has at runtime. Build it as a checked-dynamic object, then
  // check it into the expected record like any other `any` value assigned
  // to that slot.
  if (
    expected &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some(
      (prop) =>
        ts.isSpreadAssignment(prop) &&
        (lowerer.typeOf(prop.expression).flags & ts.TypeFlags.Any) !== 0,
    )
  ) {
    return lowerer.coerceToExpected(lowerDynObjectLiteral(lowerer, expr), expected);
  }
  // Unannotated JavaScript accumulator fields have no element contract.
  // Preserve their checked arrays instead of assigning never[] a numeric ABI.
  // An empty object field is a map the program adds keys to.
  if (
    !expected &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some(
      (prop) =>
        ts.isPropertyAssignment(prop) &&
        ((ts.isArrayLiteralExpression(prop.initializer) &&
          prop.initializer.elements.nodes.length === 0) ||
          (ts.isObjectLiteralExpression(prop.initializer) &&
            prop.initializer.properties.nodes.length === 0) ||
          neverTaintedJsType(lowerer, prop.initializer, lowerer.typeOf(prop.initializer))),
    )
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  if (
    !expected &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some(
      (prop) =>
        ts.isPropertyAssignment(prop) &&
        lowerer.mapTypeOf(lowerer.typeOf(prop.initializer))?.kind === "array" &&
        tryLowerExpression(lowerer, prop.initializer)?.type.kind === "dyn",
    )
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // A JS constructor parameter can hold omitted values even when its
  // documentation names a number. Inferred literal fields must preserve
  // the represented binding rather than checking it back into that type.
  if (
    !expected &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some((prop) => {
      let value = ts.isPropertyAssignment(prop)
        ? prop.initializer
        : ts.isShorthandPropertyAssignment(prop)
          ? prop.name
          : null;
      while (value && ts.isParenthesizedExpression(value)) value = value.expression;
      // A nested literal holding such a binding: building it as a static
      // record would copy the binding's object.
      if (value && (ts.isArrayLiteralExpression(value) || ts.isObjectLiteralExpression(value)))
        return jsHoldsDynObject(lowerer, value);
      if (!value || !ts.isIdentifier(value)) return false;
      const stored = lowerer.peekLocal(value)?.type ?? lowerer.globalOf(value)?.type;
      const inferred = lowerer.mapTypeOf(lowerer.typeOf(value));
      return (
        stored?.kind === "dyn" &&
        inferred !== null &&
        inferred.kind !== "dyn" &&
        lowerer.dynConvertible(inferred)
      );
    })
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // JavaScript object methods/accessors carry a live receiver. Keep the
  // literal in checked native storage instead of erasing its prototype ABI.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    (expr.properties.nodes.length === 0 ||
      expr.properties.nodes.some(
        (prop) =>
          ts.isMethodDeclaration(prop) ||
          ts.isGetAccessorDeclaration(prop) ||
          ts.isSetAccessorDeclaration(prop),
      ))
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  const loc = locOf(expr);
  // Module collection already chose checked storage for this JavaScript
  // binding. Construct in that representation: an intermediate record would
  // check nested aliases back into inferred shapes and lose their identity.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    ts.isVariableDeclaration(expr.parent) &&
    expr.parent.initializer === expr &&
    ts.isIdentifier(expr.parent.name) &&
    lowerer.globalOf(expr.parent.name)?.type.kind === "dyn"
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // A checked spread carries runtime symbol keys and receiver-sensitive
  // methods absent from its inferred record shape. Copy the real properties.
  if (
    !expected &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some(
      (property) =>
        ts.isSpreadAssignment(property) &&
        (lowerer.builtinNamespaceModuleOf(property.expression)?.startsWith("path") ||
          tryLowerExpression(lowerer, property.expression)?.type.kind === "dyn"),
    )
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  const unionClone = exact ? null : lowerUnionRecordClone(lowerer, expr);
  if (unionClone !== null) return unionClone;
  // The RUNTIME-KEYED literal (JS): a computed key that doesn't fold to a
  // compile-time string means the literal's shape is not a compile-time
  // fact — no record shape can hold it. The whole literal builds as a dyn
  // object instead (`{ [field]: criteria, actual: 0, ... }` —
  // test/common's _mustCallInner context), where keys are runtime string
  // values. TypeScript keeps the record world and its fence: this shape
  // only arises in checked-dynamic JS.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.some((p) => {
      const n = ts.isSpreadAssignment(p) ? undefined : p.name;
      return n !== undefined && ts.isComputedPropertyName(n);
    })
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // Syntax fence FIRST: unsupported member forms get their specific
  // message even when they also make the literal's type unmappable
  // (a getter or a `this`-returning method would otherwise surface as an
  // opaque type fence on the whole literal).
  // A conditional spread the field desugar cannot express is only DEFERRED
  // here: the checked-dynamic copy below (`...(c ? a : b)` is one
  // copyDataProperties of whichever arm runs) may still lower the whole
  // literal, and the fence's message fires where that declines.
  let deferredConditionalSpread: ts.SpreadAssignment | null = null;
  for (const prop of expr.properties.nodes) {
    if (ts.isSpreadAssignment(prop)) {
      // Supported shapes: FULL spreads of known record shapes read as
      // identifiers or other side-effect-free reads, all BEFORE any
      // explicit property (the field-copy desugar reads spread fields
      // first, exactly JS's eager copy order); and CONDITIONAL spreads
      // `...(c ? {k: v} : {})` — the optional-field idiom tsc types as
      // `k?: ...` — which desugar to one conditional field at the
      // spread's own position (any position: they introduce one fresh
      // name, collision-fenced below). Everything else stays fenced.
      // A conditional the distributed lowering is building one arm of
      // (lowerDistributedUnionSpread) spreads that arm's record.
      const cs =
        conditionalSpreadOf(prop.expression) ?? andSpreadOf(lowerer, prop.expression, spreadLayout);
      if (
        (cs === "unsupported" || conditionalTreeSpread(prop.expression)) &&
        conditionalRecordSpreadOf(lowerer, prop.expression) === null &&
        !lowerer.spreadArmOverrides.has(spreadSourceNode(lowerer, prop.expression))
      ) {
        deferredConditionalSpread ??= prop;
      }
      // Spread ORDER is fenced in the field-by-field desugar below, not
      // here: the index-signature merge path supports any order (keyed
      // last-write-wins writes), so `{ K: v, ...extra }` into a pure
      // Record shape compiles — the buildServiceEnv pattern.
      continue;
    }
    if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
      // JavaScript CJS-export tables reach reads through the lifted-
      // accessor path (cjsExportAccessorRead) — the literal VALUE
      // narrows to its plain fields below (accessor names are not
      // record storage; SEMANTICS.md documents the enumeration
      // divergence). TypeScript accessors lower into the shape's
      // reserved closure slots (%get:/%set: — see accessorSlotProp);
      // `this` in the body is fenced up front: the closure slot has no
      // receiver (capturing the record under construction would be an
      // RC cycle), and the generic lexical-this walk would incorrectly
      // capture an ENCLOSING method's `this` — the object-method rule.
      if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) {
        rejectThisInObjectAccessor(lowerer, prop.body ?? prop);
      }
    }
    // Unfoldable computed keys are NOT fenced here: an index-signature
    // target lowers them as runtime keyed writes (the merge path below);
    // every other target re-fences them after the merge path declined
    // (fenceUnfoldableComputedKeys).
    // Identifier keys, STRING-LITERAL keys (`"content-type": v` —
    // record field names are data, never C identifiers; the mangler
    // encodes what C can't spell), NUMERIC-LITERAL keys in their
    // canonical string spelling (`{ 0: v }` stores "0", `{ 0x10: v }`
    // stores "16" — JS's ToPropertyKey; the checker names the property
    // symbol the same way), and FOLDABLE computed keys (above).
    if (
      !prop.name ||
      !(
        ts.isIdentifier(prop.name) ||
        ts.isStringLiteral(prop.name) ||
        ts.isNumericLiteral(prop.name) ||
        ts.isBigIntLiteral(prop.name) ||
        ts.isComputedPropertyName(prop.name)
      )
    ) {
      lowerer.unsupported("SC1090", prop, "non-identifier property names");
    }
  }

  let tsType = lowerer.checker.getContextualType(expr) ?? lowerer.typeOf(expr);
  // An inferred binding pattern supplies placeholders such as
  // { nested: { value: any } }. Construct the literal's own fields so
  // those placeholders do not erase instantiated generic storage.
  if (
    !expected &&
    ts.isVariableDeclaration(expr.parent) &&
    !expr.parent.type &&
    ts.isObjectBindingPattern(expr.parent.name) &&
    expr.parent.initializer === expr
  ) {
    tsType = lowerer.typeOf(expr);
  }
  // `as never` supplies no construction layout. Keep the literal's own
  // fields so an exhaustiveness witness cannot erase a reachable value.
  if (lowerer.checker.isNeverType(tsType)) tsType = lowerer.typeOf(expr);
  // `lit satisfies T` is TYPE-LEVEL only: the expression's checker type —
  // and therefore the shape every downstream consumer sees — is the
  // literal's OWN type (T still contextually types members, so inferred
  // parameter types flow). Building at T would reshape the value tsc
  // says has the literal's type: `{...} satisfies Movable &
  // Record<string, unknown>` must NOT become an index-signature record.
  // Own type wins whenever it maps to a record; an unmappable own type
  // keeps the contextual fallback (a bare-null field whose satisfies
  // target names the wider slot type).
  {
    let p: ts.Node | undefined = expr.parent;
    while (ts.isParenthesizedExpression(p)) p = p.parent;
    if (ts.isSatisfiesExpression(p)) {
      const own = lowerer.typeOf(expr);
      if (lowerer.mapTypeOf(own)?.kind === "record") tsType = own;
    }
  }
  // An async function's return position types the literal
  // `T | PromiseLike<T>` (the lib's await-unwrapping contract). The
  // PromiseLike arm never maps, and the record the return slot actually
  // holds is exactly the checker's awaited type — strip to it BEFORE the
  // own-type fallback below: the awaited contextual type carries the
  // slot's field types (`lanIp: string | null`), which the literal's own
  // type narrows away (a field written as `lanIp: null` types as bare
  // `null`, which maps to nothing on its own).
  if (
    tsType.isUnionType() &&
    ts.constituentTypes(tsType).some((t) => ts.symbolNameOf(t.getSymbol()) === "PromiseLike")
  ) {
    tsType = lowerer.checker.getAwaitedType(tsType) ?? tsType;
  }
  let mapped = exact && expected ? expected : lowerer.mapTypeOf(tsType);
  // A checked-dynamic source has runtime keys even when later explicit
  // fields make the literal's inferred type look like a fixed record.
  // Keep a checked-dynamic destination in that representation so copying
  // preserves keys, evaluation order, and fields overwritten afterwards.
  if (
    mapped?.kind === "dyn" &&
    expr.properties.nodes.some(
      (p) =>
        ts.isSpreadAssignment(p) && lowerer.mapTypeOf(lowerer.typeOf(p.expression))?.kind === "dyn",
    )
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // A JavaScript call can contextually type an object literal as string even
  // though the literal itself is a record. Keep its own shape so a caller
  // performing ToString can convert it after the value is built.
  if (mapped?.kind === "string" && isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const own = lowerer.mapTypeOf(lowerer.typeOf(expr));
    if (own?.kind === "record") mapped = own;
  }
  // An EMPTY-record context under a NON-empty literal (`Object.keys({
  // ...process.env })` — the lib's `{}`-typed parameters admit every
  // object): `{}` carries no shape information, so the literal builds as
  // its OWN type, exactly the unmappable-context fallback below. An
  // empty LITERAL keeps the context (the shapes agree).
  if (mapped?.kind === "record" && expr.properties.nodes.length > 0) {
    const ctxShape = lowerer.shapes.get(mapped.shapeId);
    if (ctxShape && ctxShape.fields.length === 0 && !ctxShape.indexValue && !ctxShape.tuple) {
      mapped = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? mapped;
    }
  }
  // A literal with a property the contextual TYPE ITSELF lacks — only
  // reachable through type assertions and satisfies (fresh-literal
  // excess-property checks reject the direct spelling): the context
  // cannot hold the value, so the literal builds at its OWN type and the
  // slot's width coercion narrows it (divergence 36's copy stance — the
  // extra fields drop in the copy). The probe is against the CHECKER's
  // contextual type, not the mapped shape: a property the contextual
  // type carries but the shape dropped (settled value/reason,
  // generic-callable members) belongs to the drop paths below, and
  // index-signature contexts keep every key (overflow capture).
  if (mapped?.kind === "record" && expr.properties.nodes.length > 0) {
    const ctxShape = lowerer.shapes.get(mapped.shapeId);
    if (
      ctxShape &&
      !ctxShape.indexValue &&
      !ctxShape.tuple &&
      literalHasExtraProperty(
        lowerer,
        expr,
        contextFieldSet(lowerer, tsType, mapped.shapeId, ctxShape, locOf(expr), spreadLayout),
      )
    )
      mapped = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? mapped;
  }
  // A union-typed slot (`const r: Res = { kind: "ok", ... }`) contextually
  // types the literal as the WHOLE union; build the literal as its own
  // (arm) shape and let the slot's coercion wrap it into the union. An
  // unknown-typed slot (`JSON.stringify({ a: 1 })`) likewise. An
  // UNMAPPABLE context falls back the same way — the literal's own type
  // is the plain record the slot coerces. A CLASS-INSTANCE context
  // (`const p: Point = { x, y }` — tsc's structural view of data
  // classes) falls back too: the literal builds as its own record and
  // the slot's width coercion constructs through the trivial
  // parameter-property constructor (recordToClassPlan), or fences with
  // the record-shape story.

  // An index-signature literal can inherit a callable contextual type for
  // a prototype-named DATA property (notably `toString`). Object literals
  // have no call signature; construct their own data shape and let the
  // surrounding assignment/assertion enforce the destination contract.
  if (
    mapped === null ||
    mapped.kind === "union" ||
    mapped.kind === "dyn" ||
    mapped.kind === "object" ||
    mapped.kind === "func"
  ) {
    const ctxUnion = mapped?.kind === "union" ? mapped : null;
    mapped = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? mapped;
    // A literal whose own shape re-tags into NO arm of the contextual
    // union, where the union has exactly ONE record arm: build AS that
    // arm — there is no ambiguity (tsc already checked the literal
    // against the union, and the record arm is the only shape it can
    // inhabit), and the arm's field types drive every property's
    // coercion (`{ env: {...spread...}, onCleanup }` against an
    // optional options param — the env value builds by ITS contextual
    // index-signature type and wraps into the arm's `| undefined`
    // field, where the literal's own inferred width would mismatch).
    // Empty literals (`_env = {}` — the fieldless own shape) and
    // literals against PURE index-signature arms (`{ OPENSSL_CONF:
    // candidate }` — keys become overflow entries) are the same rule's
    // simplest cases. The empty-array-in-union rule, record form.
    if (ctxUnion) {
      const def = lowerer.unions.get(ctxUnion.unionId);
      const recordArms = def?.arms.filter((a) => a.kind === "record") ?? [];
      if (recordArms.length === 1) {
        const armShape = lowerer.shapes.get(recordArms[0]!.shapeId);
        if (
          (mapped?.kind !== "record" || mapped.shapeId !== recordArms[0]!.shapeId) &&
          !armShape?.tuple &&
          // `{} | undefined` supplies no layout for a populated options
          // literal, just as a bare empty-record context supplies none.
          (expr.properties.nodes.length === 0 ||
            (armShape && (armShape.fields.length > 0 || armShape.indexValue)))
        ) {
          mapped = recordArms[0]!;
        }
      } else if (recordArms.length > 1) {
        const ownShapeId = mapped?.kind === "record" ? mapped.shapeId : null;
        // SEVERAL record arms (the reducer-action / discriminated-message
        // pattern): the literal's own inferred shape re-tags into no arm
        // — its field types widened per field (`parsed: 1` against
        // `parsed: number | null`), so the IR-level candidate probe is
        // ambiguous (a narrower arm also admits the literal by dropping
        // fields). The LITERAL types tsc checked carry the discriminant
        // the shapes erased: match the literal's fields against each
        // union member's CHECKER types (literal-vs-literal field pairs
        // decide by value — the `kind: "a"` discriminant), and when
        // exactly ONE member fits, build AS that arm — its field types
        // drive every property's coercion, exactly the single-record-arm
        // rule above. Ambiguous literals keep the SC2003 fence.
        // Recursive arms can have identical stored field layouts while
        // retaining distinct nominal knots. An inferred spread shape can
        // match the wrong knot, so consult discriminants even if that shape
        // already appears in the union.
        if (
          ownShapeId === null ||
          !recordArms.some((a) => a.shapeId === ownShapeId) ||
          expr.properties.nodes.some(ts.isSpreadAssignment)
        ) {
          const arm =
            literalUnionArmOf(lowerer, expr, tsType, recordArms) ??
            (def ? writtenKeysArm(lowerer, def, literalWrittenKeys(lowerer, expr)) : null);
          if (arm) mapped = arm;
        }
      }
    }
  }
  // A literal that flows into a checked-identity view holds what the
  // declared type says its members hold, not what its own initializers
  // would give them (view-literals.ts).
  if (!exact && mapped?.kind === "record" && !isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const target = viewTargetOf(lowerer, viewContextOf(lowerer, expr, tsType));
    if (target !== null) {
      const own = lowerer.shapes.get(mapped.shapeId);
      // An accessor is a property of the dynamic object the view is.
      if (own && shapeHasAccessorSlots(own))
        return lowerDynObjectLiteral(lowerer, expr, undefined, false, true);
      mapped = viewLiteralStorage(lowerer, target, mapped) ?? mapped;
    }
  }
  // The CJS EXPORT-TABLE literal in VALUE position (JS): importers reach
  // every member through alias plumbing and accessor lifts — the record
  // VALUE exists for the module's own reads (Object.keys, internal
  // member reads), so it keeps exactly the plain fields whose values
  // lower; accessor entries and members with no value representation
  // (rest-param function types) narrow away. SEMANTICS.md documents the
  // enumeration divergence.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    (!mapped ||
      expr.properties.nodes.some(
        (p) => ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p),
      )) &&
    isCjsExportTableLiteral(expr)
  ) {
    const fields: { name: string; value: IrExpr }[] = [];
    for (const prop of expr.properties.nodes) {
      if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) continue;
      const propName = ts.isSpreadAssignment(prop) ? undefined : prop.name;
      if (!propName || !(ts.isIdentifier(propName) || ts.isStringLiteral(propName))) continue;
      const name = propName.text;
      let v: IrExpr | null = null;
      if (ts.isShorthandPropertyAssignment(prop)) {
        v = tryLowerExpression(lowerer, propName as ts.Identifier);
      } else if (ts.isPropertyAssignment(prop)) {
        v = tryLowerExpression(lowerer, prop.initializer);
      }
      if (!v || v.type.kind === "void" || v.type.kind === "caught") continue;
      if (isUnitType(v.type)) continue;
      fields.push({ name, value: v });
    }
    // Canonical (sorted) field order — the shape registry's invariant;
    // the dropped reads are all pure, so reordering loses nothing.
    fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const shapeId = lowerer.shapes.intern(
      fields.map((f) => ({ name: f.name, type: f.value.type })),
    );
    return { kind: "recordLit", fields, type: { kind: "record", shapeId }, loc };
  }
  // The JS declaration fallback, literal-side (the checked-dynamic tree-array rule's
  // object form): a literal whose shape has no static home — an
  // unmappable contextual type over unmappable own fields (the
  // PropertyDescriptorMap argument of Object.defineProperties, nested
  // descriptor records with `any` values) — builds as a dyn OBJECT:
  // each field converts through the usual dyn boundary, and dynamic
  // consumers ride the keyed-dyn paths. TypeScript keeps the fence.
  if (
    mapped?.kind === "dyn" ||
    (!mapped && isJsSourceFile(ts.getSourceFileOfNode(expr))) ||
    (!expected &&
      mapped &&
      jsOpenObjectType(expr, mapped, lowerer.shapes, lowerer.unions).kind === "dyn")
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // A literal whose own type is a union (both arms of the conditional carry
  // keys, so there is one record per arm) goes on to the distributed
  // lowering below, which builds the taken arm's record.
  if (deferredConditionalSpread && (mapped?.kind !== "union" || exact)) {
    // The checked-dynamic build copies whichever arm the conditional picks,
    // in Node's own-key order, so a shape the field desugar cannot express
    // still lands — copy then validate into the record. When the target has
    // no checked extraction the fence's own message fires.
    const fallback =
      mapped && mapped.kind === "record" ? dynSpreadLiteral(lowerer, expr, mapped, true) : null;
    if (fallback) return fallback;
    lowerer.unsupported("SC1090", deferredConditionalSpread, CONDITIONAL_SPREAD_FENCE);
  }
  if (!mapped || mapped.kind !== "record") {
    // Distribute against the contextual union when there is one (its arms
    // carry the discriminants), else against the literal's own union.
    const ctx = lowerer.mapTypeOf(tsType);
    const unionCtx = ctx?.kind === "union" ? ctx : mapped;
    const distributed = exact ? null : lowerDistributedUnionSpread(lowerer, expr, unionCtx);
    if (distributed) return distributed;
    if (deferredConditionalSpread)
      lowerer.unsupported("SC1090", deferredConditionalSpread, CONDITIONAL_SPREAD_FENCE);
    // A spread merge over UNION-typed sources (`{ ...base, ...override }`
    // with `base`, `override` of arm-union types) has one field set per
    // combination of source arms, so its own type is a union of records.
    // No single arm of the contextual union can hold that value without
    // dropping the fields the other arms contributed (Node keeps them
    // all), and a runtime tag would be a guess about which arm the value
    // "is". Build the object Node builds instead — the checked-dynamic
    // copy — and let the union's checked conversion validate it.
    if (mapped?.kind === "union") {
      if (!exact && unionCtx?.kind === "union") {
        // An `any` spread is typed as the object the source holds at run
        // time, which can be any one arm: build the checked-dynamic object
        // Node builds and let the union's checked conversion validate it.
        // A source whose mapped type is the checked-dynamic one (`dyn`) is
        // in the same position: the mapper stores no field table for it
        // (an AI SDK tool-result union whose arms differ in an `any`-typed
        // field), so its own keys are known only at run time. The literal
        // copies them in source order, writes its own fields, and the
        // conversion checks the object against the arms.
        const dynSourceSpread = expr.properties.nodes.some(
          (p) =>
            ts.isSpreadAssignment(p) &&
            ((lowerer.typeOf(p.expression).flags & ts.TypeFlags.Any) !== 0 ||
              lowerer.mapTypeOf(lowerer.typeOf(p.expression))?.kind === "dyn"),
        );
        if (dynSourceSpread)
          return lowerer.coerceToExpected(lowerDynObjectLiteral(lowerer, expr), unionCtx);
        const merged = lowerUnionSpreadMergeDyn(lowerer, expr, unionCtx);
        if (merged) return merged;
      }
      const members = tsType.isUnionType() ? ts.constituentTypes(tsType) : [tsType];
      const arms = [...new Set(members.map((m) => lowerer.checker.typeToString(m)))];
      lowerer.pushDiag(
        unionLiteralMismatchDiag(lowerer.checker.typeToString(tsType), arms, locOf(expr)),
      );
      throw new PoisonError();
    }
    lowerer.badType(expr, tsType);
  }
  // An enclosing literal that built at its OWN type (its context had no
  // layout) asks for the matching own layout of this nested literal. When
  // this literal's contextual layout cannot reach that slot, build at the
  // requested layout: the enclosing literal's coercion then decides, and
  // the width lifts (the index-signature overflow capture included) carry
  // the whole tree into the real destination. A plain-property literal
  // whose checker type IS the destination builds there directly when the
  // contextual layout would only supply a field from its overflow — the
  // copy adds nothing, since every value the literal writes lands in the
  // same field either way. Otherwise the two layers disagree and the
  // SC2002 names the source literal's own type as the expected one.
  const plainProperties = expr.properties.nodes.every(
    (p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p),
  );
  const layout: IrType & { kind: "record" } =
    expected &&
    !typeEquals(mapped, expected) &&
    (lowerer.widthLiftPlan(mapped, expected) === null ||
      (plainProperties && widthFromOverflow(lowerer, mapped, expected))) &&
    typeEquals(lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? mapped, expected)
      ? expected
      : mapped;
  let type: IrType = layout;
  // A fresh, plain literal can construct its fields directly for a known
  // destination with the same field set. This matters for inferred
  // conditional records: an empty array in one arm has no element layout
  // until the join supplies it. Existing values still use width coercion;
  // extra fields, spreads, accessors, and keyed shapes retain their paths.
  if (
    expected &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    expr.properties.nodes.every(
      (p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p),
    )
  ) {
    const own = lowerer.shapes.get(type.shapeId)!;
    const target = lowerer.shapes.get(expected.shapeId)!;
    // The field set to compare is the LITERAL's: its checker type. The
    // contextual type a few lines up can be wider than what the literal
    // writes (an unannotated method checked against a generic slot's
    // signature: `{ content, details }` under a contextual
    // `AgentToolResult<unknown>` whose optional members the literal never
    // mentions), and the destination still names the same fields as the
    // literal, so the build can construct them directly. Only when the
    // contextual build has no conversion into the destination at all: a
    // value that converts today keeps its exact construction.
    const ownType = lowerer.mapTypeOf(lowerer.typeOf(expr));
    const ownChecked =
      ownType?.kind === "record" &&
      ownType.shapeId !== type.shapeId &&
      lowerer.widthLiftPlan(type, expected) === null
        ? lowerer.shapes.get(ownType.shapeId)
        : undefined;
    const fits = (from: IrRecordShape): boolean =>
      !from.tuple &&
      !target.tuple &&
      !from.indexValue &&
      !target.indexValue &&
      !shapeHasAccessorSlots(from) &&
      !shapeHasAccessorSlots(target) &&
      target.fields.every(
        (field) =>
          from.fields.some((candidate) => candidate.name === field.name) ||
          (field.type.kind === "union" && lowerer.armTag(field.type.unionId, UNDEFINED_T) >= 0),
      ) &&
      from.fields.every((field) =>
        target.fields.some((candidate) => candidate.name === field.name),
      );
    if (fits(own) || (ownChecked !== undefined && fits(ownChecked))) {
      type = { kind: "record", shapeId: expected.shapeId };
    }
  }
  // A Date's toJSON() result keeps its null in a field with no declared
  // destination: the lib types say string.
  if (!expected) {
    for (const property of expr.properties.nodes) {
      const value = ts.isPropertyAssignment(property)
        ? property.initializer
        : ts.isShorthandPropertyAssignment(property)
          ? property.name
          : null;
      if (
        value &&
        property.name &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        isDateJsonSource(lowerer, value)
      ) {
        const widened = lowerer.runtimeOptionalRecordField(
          type,
          property.name.text,
          dateJsonType(lowerer),
        );
        if (widened.kind === "record") type = { kind: "record", shapeId: widened.shapeId };
      }
    }
  }
  let shape = lowerer.shapes.get(type.shapeId)!;
  // JavaScript Dates carry native object identity in checked storage. An
  // inferred scalar Date field would erase that identity before boxing.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    shape.fields.some((field) => field.type.kind === "date")
  ) {
    return lowerDynObjectLiteral(lowerer, expr);
  }
  // ACCESSOR properties, JS literals only (TS accessors fill the shape's
  // %get:/%set: closure slots below): no record storage exists for them,
  // so the literal's shape NARROWS to its plain fields (reads resolve
  // through the lifted accessors; Object.keys over the value omits
  // accessor names — the documented divergence).
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const accessorNames = new Set(
      expr.properties.nodes
        .filter((p) => ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p))
        .map((p) =>
          p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : "",
        )
        .filter((n) => n !== ""),
    );
    if (accessorNames.size > 0) {
      const narrowed = shape.fields.filter((f) => !accessorNames.has(f.name));
      const narrowedId = lowerer.shapes.intern(
        narrowed.map((f) => ({ ...f })),
        false,
        shape.indexValue,
      );
      type = { kind: "record", shapeId: narrowedId };
      shape = lowerer.shapes.get(narrowedId)!;
    }
  }
  const fieldTypes = new Map(shape.fields.map((f) => [f.name, f.type]));
  // The destination slot for absence purposes: the target shape's matching
  // field carries the optional-dyn flag even when a promotion changed the
  // slot's type.
  const targetSlot = (name: string, type: IrType): { type: IrType; optional?: true } => {
    const field = shape.fields.find((candidate) => candidate.name === name);
    return field?.optional === true ? { type, optional: true } : { type };
  };
  // File-scope JavaScript object bindings live in the checked-dynamic tree
  // to preserve open writes and identity. The checker can infer fields
  // from later writes; those fields must remain absent when the literal
  // is first evaluated.
  const topLevelJsDecl =
    ts.isVariableDeclaration(expr.parent) &&
    expr.parent.initializer === expr &&
    ts.isVariableStatement(expr.parent?.parent?.parent) &&
    ts.isSourceFile(expr.parent?.parent?.parent?.parent);
  const assignedProperties = expr.properties.nodes.filter(
    (prop): prop is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
      ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop),
  );
  if (
    topLevelJsDecl &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    assignedProperties.length === expr.properties.nodes.length
  ) {
    const provided = new Set(assignedProperties.map((prop) => propNameText(lowerer, prop.name)));
    if (shape.fields.some((field) => !provided.has(field.name))) {
      return lowerDynObjectLiteral(lowerer, expr);
    }
  }
  /** A conditional spread's own-key presence is runtime state: which arm
   * runs — and whether it writes the key at all — outruns the desugar's one
   * entry per name (a later conditional over an earlier contributor, an
   * index-signature slot, a required field's empty arm). Those refusals
   * retry the whole literal as Node's own-key copy into a dyn object,
   * validated into `type` afterwards. Null leaves the caller's refusal. */
  const conditionalFallback = (): IrExpr | null => dynSpreadLiteral(lowerer, expr, type, true);

  // The clone probe may lower the leading spread before declining (a
  // static `as` cast can make the checker-visible shape match while its
  // erased IR value keeps a wider shape). Reuse that exact value in the
  // ordinary spread path so lowering still happens once.
  let leadingSpreadLowered: IrExpr | null = null;

  // The overwhelmingly common immutable-update form over a record:
  // `{ ...model, changed, other: value }`. The historic lowering expanded
  // the spread into one recordGet per untouched field at EVERY site, then
  // the backends inlined all of those retains and stores into the caller.
  // A 178-field model updated hundreds of times consequently produced a
  // half-million-line LLVM function. Keep the same evaluation/ownership
  // semantics in one compact IR node: source first, explicit overrides in
  // source order, and one backend clone helper per shape.
  //
  // Stay deliberately narrow. Tuple/index/accessor shapes, conditional or
  // multiple spreads, spread-after-explicit order, and shape-changing width
  // copies retain their existing lowering and diagnostics.
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    !shape.indexValue &&
    !shape.tuple &&
    !shapeHasAccessorSlots(shape) &&
    expr.properties.nodes.length >= 2 &&
    ts.isSpreadAssignment(expr.properties.nodes[0]!) &&
    !conditionalSpreadOf(expr.properties.nodes[0]!.expression) &&
    !andSpreadOf(lowerer, expr.properties.nodes[0]!.expression, spreadLayout) &&
    expr.properties.nodes
      .slice(1)
      .every(
        (p) =>
          (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
          p.name !== undefined &&
          (ts.isIdentifier(p.name) ||
            ts.isStringLiteral(p.name) ||
            ts.isNumericLiteral(p.name) ||
            ts.isBigIntLiteral(p.name) ||
            (ts.isComputedPropertyName(p.name) && literalComputedKey(lowerer, p.name) !== null)),
      )
  ) {
    const spread = expr.properties.nodes[0]! as ts.SpreadAssignment;
    const props = expr.properties.nodes.slice(1) as (
      | ts.PropertyAssignment
      | ts.ShorthandPropertyAssignment
    )[];
    const names = props.map((p) => propNameText(lowerer, p.name!));
    const unique = new Set(names);
    const sourceType = lowerer.mapTypeOf(lowerer.typeOf(spread.expression));
    if (
      sourceType?.kind === "record" &&
      sourceType.shapeId === type.shapeId &&
      unique.size === names.length &&
      names.every((name) => fieldTypes.has(name))
    ) {
      const source = lowerer.lowerExpr(spread.expression);
      if (source.type.kind === "record" && source.type.shapeId === type.shapeId) {
        const overrides: { name: string; value: IrExpr }[] = [];
        for (let i = 0; i < props.length; i++) {
          const p = props[i]!;
          const name = names[i]!;
          const fieldType = fieldTypes.get(name)!;
          const valueNode = ts.isPropertyAssignment(p) ? p.initializer : p;
          let value = ts.isPropertyAssignment(p)
            ? lowerer.lowerExpr(p.initializer)
            : lowerer.lowerShorthandValue(p);
          value = lowerer.coerceInto(valueNode, value, fieldType);
          if (!typeEquals(value.type, fieldType))
            lowerer.badType(valueNode, lowerer.typeOf(valueNode));
          overrides.push({ name, value });
        }
        return lowerer.keyOrder.clone({
          kind: "recordClone",
          source,
          overrides,
          type,
          loc,
        });
      }
      leadingSpreadLowered = source;
    }
  }

  // A PURE index-signature target with spreads — `{ ...process.env }`,
  // `{ ...process.env, ...extraEnv }`, `{ ...env, PATH: p }` (the
  // spawn-env pattern): the field-by-field desugar below cannot
  // enumerate runtime overflow keys, so the literal lowers as ONE
  // interned merge-helper call — contributors apply in literal order
  // with keyed writes (JS last-write-wins), sources and values evaluate
  // once each in source order (the call's argument order). A CONDITIONAL
  // spread `...(c ? { k: v } : {})` contributes its one key as a ternary
  // — cond once, v lazily, the empty arm holding the value slot's
  // undefined arm (the explicit-undefined-is-absent stance: JSON and
  // child-env builders drop it, exactly Node's absent key); targets
  // with declared fields keep the historic desugar below.
  const isRuntimeComputedKey = (p: ts.ObjectLiteralElementLike): boolean =>
    !ts.isSpreadAssignment(p) &&
    p.name !== undefined &&
    ts.isComputedPropertyName(p.name) &&
    literalComputedKey(lowerer, p.name) === null;
  if (
    shape.indexValue &&
    shape.fields.length === 0 &&
    !shape.tuple &&
    (expr.properties.nodes.some((p) => ts.isSpreadAssignment(p)) ||
      expr.properties.nodes.some(isRuntimeComputedKey))
  ) {
    // A conditional spread needs the value slot's undefined arm to hold its
    // empty branch. A slot WITHOUT one (a `null | string` header map) takes
    // the checked-dynamic literal instead, which writes the key only when
    // the condition holds and validates the result against the target type;
    // decide BEFORE any contributor lowers (the fallback re-lowers the
    // whole literal). Reading the slot's own arm (never coercing a unit
    // into it) keeps a literal that merges statically byte-identical: the
    // probe would otherwise register a stranding trap the literal never
    // needs.
    const slotHoldsUndefined =
      shape.indexValue.kind === "dyn" ||
      (shape.indexValue.kind === "union" &&
        lowerer.armTag(shape.indexValue.unionId, UNDEFINED_T) >= 0);
    if (
      !slotHoldsUndefined &&
      expr.properties.nodes.some(
        (p) =>
          ts.isSpreadAssignment(p) &&
          (conditionalSpreadOf(p.expression) !== null ||
            andSpreadOf(lowerer, p.expression, spreadLayout) !== null),
      )
    ) {
      const conditionalDyn = conditionalFallback();
      if (conditionalDyn) return conditionalDyn;
    }
    const contributors: IndexMergeContributor[] = [];
    let mergeable = true;
    for (const prop of expr.properties.nodes) {
      if (ts.isSpreadAssignment(prop)) {
        const cs =
          conditionalSpreadOf(prop.expression) ??
          andSpreadOf(lowerer, prop.expression, spreadLayout);
        if (cs === "unsupported" || (cs && cs.props.length !== 1)) {
          const conditionalDyn = conditionalFallback();
          if (conditionalDyn) return conditionalDyn;
          lowerer.unsupported(
            "SC1090",
            prop,
            "conditional spreads beyond `...(c ? { field: v } : {})` (exactly one property against an empty arm)",
          );
        }
        if (cs) {
          const absent = lowerer.wrappedUndefined(shape.indexValue, locOf(prop));
          if (!absent) {
            lowerer.unsupported(
              "SC1090",
              prop,
              `conditional spreads into '${lowerer.fmt(shape.indexValue)}'-valued index-signature keys (the empty arm needs an undefined arm to hold — write the key in an if statement instead)`,
            );
          }
          const csProp = cs.props[0]!;
          const cond = lowerer.lowerCondition(cs.cond);
          const vNode: ts.Node = ts.isPropertyAssignment(csProp) ? csProp.initializer : csProp;
          const v = lowerer.intoIndexValueSlot(
            ts.isPropertyAssignment(csProp)
              ? lowerer.lowerExpr(csProp.initializer)
              : lowerer.lowerShorthandValue(csProp),
            shape.indexValue,
            vNode,
          );
          contributors.push({
            kind: "condField",
            name: propNameText(lowerer, csProp.name),
            value: {
              kind: "ternary",
              cond,
              then: cs.whenTrue ? v : absent,
              else_: cs.whenTrue ? absent : v,
              type: shape.indexValue,
              loc: locOf(prop),
            },
          });
          continue;
        }
        let src = lowerer.lowerExpr(prop.expression);
        const maybeRecord = optionalRecordSpreadSource(lowerer, src);
        if (maybeRecord !== null) {
          fenceAccessorSpreadSource(lowerer, prop, lowerer.shapes.get(maybeRecord.shapeId));
          contributors.push({
            kind: "spread",
            shapeId: maybeRecord.shapeId,
            value: maybeRecord.value,
            maybeAbsent: {
              unionId: maybeRecord.unionId,
              recordTag: maybeRecord.recordTag,
              undefinedTag: maybeRecord.undefinedTag,
            },
          });
          continue;
        }
        src = lowerOptionalIndexSpreadSource(lowerer, src, locOf(prop)) ?? src;
        src = dynIndexSpreadSource(lowerer, src, type, locOf(prop)) ?? src;
        if (src.type.kind !== "record") {
          lowerer.unsupported(
            "SC1090",
            prop,
            `object spread of '${lowerer.fmt(src.type)}' sources into an index-signature shape (only index-signature records merge — ${NARROW_FIRST})`,
          );
        }
        fenceAccessorSpreadSource(lowerer, prop, lowerer.shapes.get(src.type.shapeId));
        contributors.push({ kind: "spread", shapeId: src.type.shapeId, value: src });
        continue;
      }
      if (
        (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
        prop.name &&
        (ts.isIdentifier(prop.name) ||
          ts.isStringLiteral(prop.name) ||
          ts.isNumericLiteral(prop.name) ||
          ts.isBigIntLiteral(prop.name) ||
          (ts.isComputedPropertyName(prop.name) && literalComputedKey(lowerer, prop.name) !== null))
      ) {
        const value = ts.isPropertyAssignment(prop)
          ? lowerer.intoIndexValueSlot(
              lowerer.lowerExpr(prop.initializer),
              shape.indexValue,
              prop.initializer,
            )
          : lowerer.intoIndexValueSlot(lowerer.lowerShorthandValue(prop), shape.indexValue, prop);
        contributors.push({ kind: "field", name: propNameText(lowerer, prop.name), value });
        continue;
      }
      // A RUNTIME-keyed property (`{ ...m, ["a" + "b"]: "" }`, `{ [K]:
      // v }` where K is a runtime string): the key evaluates before its
      // value (JS's per-property order — both are helper arguments) and
      // writes through the signature exactly like a spread's keys.
      // Number/boolean/unknown keys stringify (ToPropertyKey).
      if (ts.isPropertyAssignment(prop) && ts.isComputedPropertyName(prop.name)) {
        let k = lowerer.lowerExpr(prop.name.expression);
        if (k.type.kind === "union" && lowerer.dynConvertible(k.type))
          k = lowerer.coerceToExpected(k, DYN);
        if (k.type.kind === "f64" || k.type.kind === "bool" || k.type.kind === "dyn") {
          k = { kind: "toString", operand: k, type: STRING, loc: locOf(prop.name) };
        }
        if (k.type.kind !== "string") {
          lowerer.unsupported(
            "SC1090",
            prop.name,
            `'${lowerer.fmt(k.type)}'-typed computed property keys (string, number, boolean, and unknown keys stringify)`,
          );
        }
        const value = lowerer.intoIndexValueSlot(
          lowerer.lowerExpr(prop.initializer),
          shape.indexValue,
          prop.initializer,
        );
        contributors.push({ kind: "keyedField", key: k, value });
        continue;
      }
      mergeable = false;
      break;
    }
    if (mergeable) {
      const helper = lowerIndexMergeHelper(lowerer, type.shapeId, contributors, loc);
      if (helper === null) {
        lowerer.unsupported(
          "SC1090",
          expr,
          `object spread into '${lowerer.fmt(type)}' from these source shapes (spread sources must be index-signature records whose value type is, or lifts into, the target's)`,
        );
      }
      return {
        kind: "call",
        callee: helper,
        args: contributors.flatMap((c) => (c.kind === "keyedField" ? [c.key, c.value] : [c.value])),
        type,
        loc,
      };
    }
  }
  // Unfoldable computed keys outside the index-signature merge path.
  for (const prop of expr.properties.nodes) {
    if (isRuntimeComputedKey(prop))
      return runtimeKeyedDynLiteral(lowerer, expr, prop, type, expected);
  }

  // A declared destination combining fixed records and runtime-keyed
  // sources needs both layouts. Apply each source before evaluating the
  // next expression, with checked overflow collisions and optional-field
  // completion. Extra runtime keys follow the declared-shape width policy.
  if (
    !shape.indexValue &&
    !shape.tuple &&
    shape.fields.length > 0 &&
    expr.properties.nodes.length > 0 &&
    expr.properties.nodes.every(
      (p) =>
        ts.isSpreadAssignment(p) &&
        !conditionalSpreadOf(p.expression) &&
        !andSpreadOf(lowerer, p.expression, spreadLayout),
    ) &&
    expr.properties.nodes.some((p) => {
      const t = lowerer.mapTypeOf(lowerer.typeOf((p as ts.SpreadAssignment).expression));
      return (
        t?.kind === "dyn" || (t?.kind === "record" && !!lowerer.shapes.get(t.shapeId)?.indexValue)
      );
    })
  ) {
    return lowerDeclaredSpreadMerge(lowerer, expr, type, shape, loc);
  }

  const shapeMismatch: (node: ts.Node) => never = (node) => {
    const own = lowerer.mapTypeOf(lowerer.typeOf(expr));
    lowerer.pushDiag(
      recordShapeMismatchDiag(
        lowerer.fmt(type),
        own ? lowerer.fmt(own) : lowerer.checker.typeToString(lowerer.typeOf(expr)),
        locOf(node),
        own?.kind === "record" && type.kind === "record"
          ? (lowerer.describeRecordWidthBlocker(own.shapeId, type.shapeId) ?? undefined)
          : undefined,
      ),
    );
    throw new PoisonError();
  };

  const fields: { name: string; value: IrExpr; overflow?: true }[] = [];
  const spreadStmts: IrStmt[] = [];
  const hasSpread = expr.properties.nodes.some(ts.isSpreadAssignment);
  const captured = new Set<IrExpr>();
  const capture = (value: IrExpr): IrExpr => {
    const local = lowerer.declareHiddenLocal("%spreadValue", value.type);
    spreadStmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
    const ref = varRef(local.id, value.type, value.loc);
    captured.add(ref);
    return ref;
  };
  // A pending field value may carry the ABSENT state (an omitted
  // conditional-spread arm, a spread source lacking the key). That state
  // only lives in a field slot, so a snapshot splits the value into a
  // captured ordinary value and a pure presence test over captured
  // conditions, then rebuilds `present ? value : absent` (arms stay lazy:
  // the captured value keeps the original ternary structure).
  const containsAbsent = (value: IrExpr): boolean =>
    value.kind === "fieldAbsent" ||
    (value.kind === "ternary" && (containsAbsent(value.then) || containsAbsent(value.else_)));
  const captureField = (value: IrExpr): IrExpr => {
    if (captured.has(value)) return value;
    if (!containsAbsent(value)) return capture(value);
    if (value.kind === "fieldAbsent") return value;
    const split = (v: IrExpr): { value: IrExpr; present: IrExpr } => {
      if (v.kind === "fieldAbsent") {
        return {
          // An optional checked-dynamic slot's absent marker has no union
          // wrapper: its ordinary value is the checked-dynamic undefined.
          value:
            v.type.kind === "dyn"
              ? dynUndefinedExpr(v.loc)
              : lowerer.wrappedUndefined(v.type, v.loc)!,
          present: { kind: "boolLit", value: false, type: BOOL, loc: v.loc },
        };
      }
      if (v.kind === "ternary" && containsAbsent(v)) {
        // Conditions snapshot here too. Nested conditions come from the
        // spread desugar's own presence tests over captured sources, so
        // evaluating them eagerly is unobservable.
        const cond =
          v.cond.kind === "varRef" || v.cond.kind === "boolLit" ? v.cond : capture(v.cond);
        const t = split(v.then);
        const e = split(v.else_);
        return {
          value: { ...v, cond, then: t.value, else_: e.value },
          present: {
            kind: "ternary",
            cond,
            then: t.present,
            else_: e.present,
            type: BOOL,
            loc: v.loc,
          },
        };
      }
      return { value: v, present: { kind: "boolLit", value: true, type: BOOL, loc: v.loc } };
    };
    const parts = split(value);
    const ref = capture(parts.value);
    const out: IrExpr = {
      kind: "ternary",
      cond: parts.present,
      then: ref,
      else_: {
        kind: "fieldAbsent",
        // An optional checked-dynamic slot's state carries no union.
        ...(value.type.kind === "union" ? { unionId: value.type.unionId } : {}),
        type: value.type,
        loc: value.loc,
      },
      type: value.type,
      loc: value.loc,
    };
    captured.add(out);
    return out;
  };
  // Field names introduced by conditional spreads: their ternary carries
  // the spread's whole evaluation (cond once, value lazily), so a LATER
  // contributor overriding one would drop that evaluation without a
  // diagnostic — collisions fence in both directions.
  const conditionalNames = new Set<string>();
  // Member names DROPPED from the shape (JS deferral — unlowerable pure
  // member reads narrow away; see the catch in the property loop).
  const droppedNames = new Set<string>();
  // The order this literal creates its keys in (key-order-witness.ts).
  const orderSegments: KeyOrderSegment[] = [];
  // The literal's contributors when a spread drops source keys the target
  // has no slot for (key-order-witness.ts keepWidthSpreads). The per-field
  // conditional-spread desugar leaves the literal to the static copy; a
  // conditional spread lowered as a `Record | undefined` source contributes
  // like any other spread source.
  const widthSegments: WidthSegment[] = [];
  let widthDrops = false;
  let widthBlocked = false;
  // Whether a conditional spread of this literal carries a key the target
  // declares no slot for (conditionalWidthSpread).
  const widthLiteral = expr.properties.nodes.some((p) => {
    if (!ts.isSpreadAssignment(p)) return false;
    const c = conditionalSpreadOf(p.expression) ?? andSpreadOf(lowerer, p.expression, spreadLayout);
    return (
      c !== null && c !== "unsupported" && conditionalWidthSpread(lowerer, c, shape, type) !== null
    );
  });
  // A checked-dynamic spread source's own keys are a run-time fact: even
  // when the checker's shape fits the target, the copied object can hold
  // more (slice 3).
  let widthDynSource = false;
  for (let propIndex = 0; propIndex < expr.properties.nodes.length; propIndex++) {
    const prop = expr.properties.nodes[propIndex]!;
    // A later contributor can mutate an earlier source or overwrite a
    // value with effects. Snapshot pending fields at their source position,
    // before evaluating the next contributor, even if they are overwritten.
    if (hasSpread) {
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i]!;
        field.value = captureField(field.value);
      }
    }
    if (ts.isSpreadAssignment(prop)) {
      const cs =
        conditionalSpreadOf(prop.expression) ?? andSpreadOf(lowerer, prop.expression, spreadLayout);
      // A conditional spread carrying a key the target declares no slot for
      // (`{ format, ...(m && { errorMessage: m }) }` into `{ format: string }`):
      // Node's object holds that key whenever the spread runs. The per-field
      // desugar has nowhere to put it, so the spread lowers as the
      // `Record | undefined` source it is (cond once, the literal only when
      // its arm is taken), which the record-arm copy below handles: declared
      // keys copy when present and the others stay on the literal's kept
      // source view.
      // Once one conditional spread of the literal keeps undeclared keys, the
      // others take the same path: the per-field desugar has no width
      // segment, and blocking the kept source would drop the first one's keys.
      const widthConditional =
        cs && cs !== "unsupported"
          ? conditionalWidthSpread(lowerer, cs, shape, type, widthLiteral)
          : null;
      if (cs && cs !== "unsupported" && widthConditional === null) {
        widthBlocked = true;
        // `...(c ? { k: v } : {})` — one conditional field per carried
        // property at the spread's own position: cond evaluates exactly
        // once (into a hidden local when several fields test it), each
        // `v` only when the non-empty arm is taken (ternary arms are
        // lazy), in property order, and the empty arm holds the interned
        // undefined arm — exactly the omitted-optional-field
        // representation, which is also why the target fields must be
        // optional (tsc types the idiom that way).
        let cond: IrExpr | null = null;
        for (const csProp of cs.props) {
          const name = propNameText(lowerer, csProp.name);
          const fieldType = fieldTypes.get(name);
          if (!fieldType) {
            if (shape.indexValue) {
              const conditionalDyn = conditionalFallback();
              if (conditionalDyn) return conditionalDyn;
              lowerer.unsupported(
                "SC1090",
                prop,
                "conditional spreads into index-signature keys (overflow entries model presence — write the key in an if statement instead)",
              );
            }
            shapeMismatch(prop);
          }
          // An 'unknown' slot holds the checked-dynamic undefined for the
          // empty arm, the absent-property read the width copy uses too.
          const absent =
            lowerer.absentFieldValue(targetSlot(name, fieldType), locOf(prop)) ??
            (fieldType.kind === "dyn" ? dynUndefinedExpr(locOf(prop)) : null);
          if (!absent) {
            const conditionalDyn = conditionalFallback();
            if (conditionalDyn) return conditionalDyn;
            lowerer.unsupported(
              "SC1090",
              prop,
              `conditional spreads onto the required field '${name}' (the empty arm leaves it undefined — declare the field optional)`,
            );
          }
          if (fields.some((f) => f.name === name)) {
            const conditionalDyn = conditionalFallback();
            if (conditionalDyn) return conditionalDyn;
            lowerer.unsupported(
              "SC1090",
              prop,
              `conditional spread of '${name}' over an earlier '${name}' (the desugar keeps one entry per name — restructure so each name has one contributor)`,
            );
          }
          if (cond === null) {
            cond = lowerer.lowerCondition(cs.cond);
            if (cs.props.length > 1) cond = capture(cond);
          }
          const valueNode = ts.isPropertyAssignment(csProp) ? csProp.initializer : csProp;
          let v = ts.isPropertyAssignment(csProp)
            ? lowerer.lowerExpr(csProp.initializer)
            : lowerer.lowerShorthandValue(csProp);
          v = lowerer.coerceInto(valueNode, v, fieldType);
          if (!typeEquals(v.type, fieldType)) lowerer.badType(valueNode, lowerer.typeOf(valueNode));
          conditionalNames.add(name);
          orderSegments.push({ kind: "key", name, definite: false });
          fields.push({
            name,
            value: {
              kind: "ternary",
              cond,
              then: cs.whenTrue ? v : absent,
              else_: cs.whenTrue ? absent : v,
              type: fieldType,
              loc: locOf(prop),
            },
          });
        }
        continue;
      }
      // `{ ...base, ... }` — field-by-field copy of a known record
      // shape. Every source field must land on the target shape with an
      // equal type (a wider source would DROP fields JS keeps —
      // the width fence, same as literals). Later contributors override
      // earlier ones (JS last-write-wins). Evaluate the source exactly
      // once, including empty sources and those whose fields are all
      // overridden. Field snapshots above preserve the copy order.
      const srcNode = spreadSourceNode(lowerer, prop.expression);
      const condRecord = widthConditional ?? conditionalRecordSpreadOf(lowerer, prop.expression);
      let srcLowered = capture(
        condRecord !== null
          ? lowerConditionalRecordSpread(lowerer, condRecord, locOf(prop))
          : prop === expr.properties.nodes[0] && leadingSpreadLowered !== null
            ? leadingSpreadLowered
            : (lowerer.spreadArmOverrides.get(srcNode) ?? lowerer.lowerExpr(srcNode)),
      );
      {
        const narrowed = checkedSpreadSource(lowerer, srcNode, srcLowered);
        if (narrowed !== null) srcLowered = capture(narrowed);
      }
      if (srcLowered.kind !== "varRef") widthBlocked = true;
      else {
        widthSegments.push({ kind: "spread", value: srcLowered });
        if (srcLowered.type.kind === "dyn") widthDynSource = true;
      }
      // Array callbacks can receive a record-or-undefined ABI even when
      // TypeScript describes a required record. Select the copy strategy
      // from that stored representation so absent sources copy nothing.
      // Checked-dynamic bindings still use the checker's field contract.
      const srcType =
        srcLowered.type.kind === "dyn"
          ? lowerer.mapTypeOf(lowerer.typeOf(srcNode))
          : srcLowered.type;
      // `...options.installConfig` — a spread of `Partial<X> | undefined`
      // (the optional-options merge idiom `{ ...DEFAULTS, ...overrides }`):
      // JS spreads nothing for the unit arm and copies present keys
      // otherwise. Per target field the desugar builds
      // `present ? extracted : earlier` — present tests the source's
      // record tag AND (optional source fields) the field's own value
      // arm; absent keeps the earlier contributor's value (both reads
      // are pure, so the reorder into the ternary is unobservable).
      if (srcType?.kind === "union") {
        const def = lowerer.unions.get(srcType.unionId);
        const recArms = def?.arms.filter((a) => a.kind === "record") ?? [];
        if (
          !def ||
          recArms.length === 0 ||
          !def.arms.every((a) => a.kind === "record" || isUnitType(a))
        ) {
          lowerer.unsupported(
            "SC1090",
            prop,
            `object spread of '${lowerer.fmt(srcType)}' sources (only known record shapes spread — ${NARROW_FIRST})`,
          );
        }
        // A checked-dynamic VALUE under the union-mapped checker type
        // (a JS dyn-holding binding): the present/absent desugar tests
        // union tags a dyn box does not carry — fence honestly instead
        // of the validator's ICE.
        const probedSrc = srcLowered ?? tryLowerExpression(lowerer, srcNode);
        if (probedSrc?.type.kind === "dyn") {
          lowerer.unsupported(
            "SC1090",
            prop,
            `object spread of a checked-dynamic '${lowerer.fmt(srcType)}' source (${NARROW_FIRST})`,
          );
        }
        // Several record arms: each arm contributes its own fields behind its
        // tag test, wrapping the earlier contributor, so a key that arm lacks
        // keeps the earlier value (JS copies only the arm's own keys).
        for (const recArmCandidate of recArms) {
          const recArm = recArmCandidate as IrType & { kind: "record" };
          const recTag = def.arms.indexOf(recArm);
          const srcShape = lowerer.shapes.get(recArm.shapeId);
          if (!srcShape)
            throw new InternalCompilerError(
              `lowerer bug: spread of unknown shape ${recArm.shapeId}`,
            );
          fenceAccessorSpreadSource(lowerer, prop, srcShape);
          if (srcShape.indexValue || shape.indexValue) {
            const fallback = dynSpreadLiteral(lowerer, expr, type);
            if (fallback) return fallback;
            lowerer.unsupported(
              "SC1090",
              prop,
              "object spread involving index-signature shapes (overflow keys are runtime state — copy the fields you need explicitly)",
            );
          }
          // Names a LATER contributor unconditionally defines (definesAfter,
          // one pass over the literal's contributors).
          const definedLater = definesAfter(propIndex);
          const srcRef = (): IrExpr => srcLowered ?? lowerer.lowerExpr(srcNode);
          const srcNarrowed = (): IrExpr => ({
            kind: "unionNarrow",
            unionId: srcType.unionId,
            tag: recTag,
            value: srcRef(),
            type: recArm,
            loc: locOf(prop),
          });
          // The source PROVEN present: the checked extraction `x!` lowers to
          // (narrowedArmHelper + checkedNarrowCall). A required target field
          // with no earlier contributor has no absent representation, so
          // `{ ...maybeRecord }` into it must find the record: the unit arm
          // throws the catchable TypeError instead of leaving the slot unset
          // (divergence 38's lying-assertion stance — the checker typed the
          // spread's fields optional, so only a cast or an unchecked indexed
          // read reaches this shape).
          const srcPresent = (): IrExpr => {
            const helper = lowerer.narrowedArmHelper(srcType.unionId, recArm, locOf(prop));
            return helper
              ? lowerer.checkedNarrowCall(helper, srcRef(), recArm, locOf(prop))
              : srcNarrowed();
          };
          orderSegments.push({ kind: "spread", shapeId: recArm.shapeId, maybeAbsent: true });
          for (const f of srcShape.fields) {
            spreadLayoutWork.fieldInspections++;
            if ((definedLater.get(f.name) ?? -1) > propIndex) continue;
            const targetType = fieldTypes.get(f.name);
            // No slot on the target shape: the static copy skips the field,
            // and the literal keeps it through a kept source view when the
            // program can observe it (keepWidthSpreads).
            if (!targetType) {
              widthDrops = true;
              continue;
            }
            if (conditionalNames.has(f.name)) {
              const conditionalDyn = conditionalFallback();
              if (conditionalDyn) return conditionalDyn;
              lowerer.unsupported(
                "SC1090",
                prop,
                `spread of '${f.name}' over an earlier conditional spread (the desugar keeps one entry per name — restructure so each name has one contributor)`,
              );
            }
            const fRead = (present = false): IrExpr => ({
              kind: "recordGet",
              obj: present ? srcPresent() : srcNarrowed(),
              shapeId: recArm.shapeId,
              field: f.name,
              type: f.type,
              loc: locOf(prop),
            });
            let cond: IrExpr = {
              kind: "unionIsTag",
              unionId: srcType.unionId,
              tag: recTag,
              negated: false,
              value: srcRef(),
              type: BOOL,
              loc: locOf(prop),
            };
            let thenVal: IrExpr;
            // A source field that can be absent copies only when present.
            const fieldPresent = (): IrExpr => ({
              kind: "logical",
              op: "&&",
              left: cond,
              right: {
                kind: "recordHas",
                obj: {
                  kind: "unionNarrow",
                  unionId: srcType.unionId,
                  tag: recTag,
                  value: srcRef(),
                  type: recArm,
                  loc: locOf(prop),
                },
                shapeId: recArm.shapeId,
                field: f.name,
                type: BOOL,
                loc: locOf(prop),
              },
              type: BOOL,
              loc: locOf(prop),
            });
            const canBeAbsent =
              (f.type.kind === "union" && lowerer.armTag(f.type.unionId, UNDEFINED_T) >= 0) ||
              (f.optional === true && f.type.kind === "dyn");
            if (typeEquals(f.type, targetType)) {
              thenVal = fRead();
              if (canBeAbsent) cond = fieldPresent();
            } else if (
              f.type.kind === "union" &&
              lowerer.armTag(f.type.unionId, UNDEFINED_T) >= 0 &&
              typeEquals(lowerer.stripUndefinedArm(f.type), targetType)
            ) {
              // Optional source field into a required target slot: present
              // means the source holds the record AND the field its value
              // arm — the spread-override completion, union-source form.
              const ftUndef = lowerer.armTag(f.type.unionId, UNDEFINED_T);
              cond = {
                kind: "logical",
                op: "&&",
                left: cond,
                right: {
                  kind: "unionIsTag",
                  unionId: f.type.unionId,
                  tag: ftUndef,
                  negated: true,
                  value: fRead(),
                  type: BOOL,
                  loc: locOf(prop),
                },
                type: BOOL,
                loc: locOf(prop),
              };
              const ftDef = lowerer.unions.get(f.type.unionId);
              if (targetType.kind === "union") {
                const retag = lowerer.unionRetagHelper(
                  f.type.unionId,
                  targetType.unionId,
                  locOf(prop),
                );
                if (!retag) {
                  lowerer.pushDiag(
                    recordShapeMismatchDiag(
                      lowerer.fmt(type),
                      lowerer.fmt(recArm),
                      locOf(prop),
                      `spread field '${f.name}': '${lowerer.fmt(f.type)}' cannot re-tag into '${lowerer.fmt(targetType)}' behind the present-test`,
                    ),
                  );
                  throw new PoisonError();
                }
                thenVal = {
                  kind: "call",
                  callee: retag,
                  args: [fRead()],
                  type: targetType,
                  loc: locOf(prop),
                };
              } else if (
                ftDef &&
                ftDef.arms.length === 2 &&
                lowerer.armTag(f.type.unionId, targetType) >= 0
              ) {
                thenVal = {
                  kind: "unionNarrow",
                  unionId: f.type.unionId,
                  tag: lowerer.armTag(f.type.unionId, targetType),
                  value: fRead(),
                  type: targetType,
                  loc: locOf(prop),
                };
              } else {
                lowerer.pushDiag(
                  recordShapeMismatchDiag(
                    lowerer.fmt(type),
                    lowerer.fmt(recArm),
                    locOf(prop),
                    `spread field '${f.name}': '${lowerer.fmt(f.type)}' cannot narrow into '${lowerer.fmt(targetType)}' behind the present-test`,
                  ),
                );
                throw new PoisonError();
              }
            } else {
              // The width-lift fallback (arm wrap, re-tag, nested
              // reshape) — the same per-field rule the slot coercion
              // applies. Runs AFTER the optional-completion branch: a
              // present-test has its own semantics a re-tag's stranded
              // undefined trap must not shadow.
              const lift = lowerer.widthLiftPlan(f.type, targetType);
              if (!lift) {
                lowerer.pushDiag(
                  recordShapeMismatchDiag(
                    lowerer.fmt(type),
                    lowerer.fmt(recArm),
                    locOf(prop),
                    `spread field '${f.name}': '${lowerer.fmt(f.type)}' does not lift into '${lowerer.fmt(targetType)}'`,
                  ),
                );
                throw new PoisonError();
              }
              thenVal = lowerer.applyWidthLift(lift, fRead(), targetType, locOf(prop));
              if (canBeAbsent) cond = fieldPresent();
            }
            const at = fields.findIndex((x) => x.name === f.name);
            const elseVal =
              at >= 0
                ? fields[at]!.value
                : lowerer.absentFieldValue(targetSlot(f.name, targetType), locOf(prop));
            if (!elseVal) {
              if (canBeAbsent) {
                // The FIELD itself can be missing from a present source:
                // no extraction makes it exist.
                lowerer.unsupported(
                  "SC1090",
                  prop,
                  `object spread of '${lowerer.fmt(srcType)}' sources where '${f.name}' has no earlier contributor (the absent arm leaves the required field unset — spread defaults first: { ...defaults, ...overrides })`,
                );
              }
              // No earlier contributor and the target slot cannot be absent:
              // the source must be here. Copy through the checked extraction
              // (the absent unit arm throws) — the same read the width lift
              // below wraps, so a lift still applies.
              let strict = fRead(true);
              if (!typeEquals(f.type, targetType)) {
                const lift = lowerer.widthLiftPlan(f.type, targetType);
                if (!lift) {
                  lowerer.pushDiag(
                    recordShapeMismatchDiag(
                      lowerer.fmt(type),
                      lowerer.fmt(recArm),
                      locOf(prop),
                      `spread field '${f.name}': '${lowerer.fmt(f.type)}' does not lift into '${lowerer.fmt(targetType)}'`,
                    ),
                  );
                  throw new PoisonError();
                }
                strict = lowerer.applyWidthLift(lift, strict, targetType, locOf(prop));
              }
              fields.push({ name: f.name, value: strict });
              continue;
            }
            const merged: IrExpr = {
              kind: "ternary",
              cond,
              then: thenVal,
              else_: elseVal,
              type: targetType,
              loc: locOf(prop),
            };
            if (at >= 0) fields[at] = { name: f.name, value: merged };
            else fields.push({ name: f.name, value: merged });
          }
        }
        continue;
      }
      if (srcType?.kind !== "record") {
        const fallback = dynSpreadLiteral(lowerer, expr, type);
        if (fallback) return fallback;
        lowerer.unsupported(
          "SC1090",
          prop,
          `object spread of '${srcType ? lowerer.fmt(srcType) : lowerer.checker.typeToString(lowerer.typeOf(srcNode))}' sources (only known record shapes spread — ${NARROW_FIRST})`,
        );
      }
      const srcShape = lowerer.shapes.get(srcType.shapeId);
      if (!srcShape)
        throw new InternalCompilerError(`lowerer bug: spread of unknown shape ${srcType.shapeId}`);
      fenceAccessorSpreadSource(lowerer, prop, srcShape);
      // Index-signature shapes carry runtime-keyed overflow entries the
      // field-by-field desugar cannot enumerate — fenced on either side.
      if (srcShape.indexValue || shape.indexValue) {
        const fallback = dynSpreadLiteral(lowerer, expr, type);
        if (fallback) return fallback;
        lowerer.unsupported(
          "SC1090",
          prop,
          "object spread involving index-signature shapes (overflow keys are runtime state — copy the fields you need explicitly)",
        );
      }
      // Names a LATER contributor unconditionally defines: copying such a
      // source field is dead under JS last-write-wins (and spread reads
      // are side-effect-free), so it neither lowers nor width-checks —
      // the spread-then-override completion `{ ...config, stateDir }`
      // narrows an optional source field into a required target slot
      // exactly like Node does. Conditional spreads don't count (their
      // empty arm defines nothing) — their own collision fences hold.
      const definedLater = definesAfter(propIndex);
      // A checked-dynamic source's keys are a run-time fact.
      orderSegments.push(
        srcLowered.type.kind === "dyn"
          ? { kind: "opaque" }
          : {
              kind: "spread",
              shapeId: srcType.shapeId,
              maybeAbsent: false,
              ...(srcLowered.kind === "varRef" ? { value: srcLowered } : {}),
            },
      );
      for (const f of srcShape.fields) {
        spreadLayoutWork.fieldInspections++;
        if ((definedLater.get(f.name) ?? -1) > propIndex) continue;
        let targetType = fieldTypes.get(f.name);
        // A source field with NO slot on the target shape: the static
        // copy skips it (the read is pure, so skipping evaluates nothing),
        // and the literal keeps it through a kept source view when the
        // program can observe the target (keepWidthSpreads).
        if (!targetType) {
          if (srcLowered.type.kind !== "dyn") widthDrops = true;
          continue;
        }
        // A runtime-optional source field (an unchecked indexed read the
        // checker calls present) keeps its undefined arm in the copy, as a
        // property initialized from that read would.
        const runtimeOptionalField = lowerer.isRuntimeOptionalField(srcType.shapeId, f.name);
        const promotedField = runtimeOptionalField
          ? lowerer.runtimeOptionalWidening(f.type, targetType)
          : null;
        if (promotedField) {
          type = lowerer.runtimeOptionalRecordField(type, f.name, promotedField);
          if (type.kind === "record") shape = lowerer.shapes.get(type.shapeId)!;
          fieldTypes.set(f.name, promotedField);
          targetType = promotedField;
        }
        const lift = typeEquals(f.type, targetType)
          ? null
          : lowerer.widthLiftPlan(f.type, targetType);
        if (!typeEquals(f.type, targetType) && !lift) {
          // Print the SOURCE shape, not the literal's own type: the
          // checker's own type already has later overrides applied, so
          // it can render identically to the target while the spread
          // source (the thing that actually mismatches) differs — an
          // invisible difference is a diagnostics bug.
          lowerer.pushDiag(
            recordShapeMismatchDiag(
              lowerer.fmt(type),
              lowerer.fmt(srcType),
              locOf(prop),
              `spread field '${f.name}': '${lowerer.fmt(f.type)}' does not lift into '${lowerer.fmt(targetType)}'`,
            ),
          );
          throw new PoisonError();
        }
        const obj = srcLowered ?? lowerer.lowerExpr(srcNode);
        // A record-mapped CHECKER type whose VALUE lives in the checked-dynamic tree (a
        // JS file-scope object-literal global): read each field from
        // the checked-dynamic tree (dynKeyGet) and VALIDATE it into the source shape's
        // field type (dynCheck) — the checked-dynamic member-read
        // discipline. A missing key answers the dyn undefined, exactly
        // the undefined-armed optional's absent case; a mismatched
        // runtime value throws the catchable TypeError instead of
        // producing a wrong copy. Runtime-ADDED keys drop — width subtyping in
        // spread clothing, divergence 36's stance.
        let value: IrExpr;
        if (obj.type.kind === "dyn") {
          if (
            !canDynCheckTo(
              f.type,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            )
          ) {
            lowerer.unsupported(
              "SC1100",
              prop,
              `object spread of a checked-dynamic source whose field '${f.name}' ('${lowerer.fmt(f.type)}') cannot validate out of the checked-dynamic tree (copy the fields explicitly)`,
            );
          }
          value = {
            kind: "dynCheck",
            value: {
              kind: "dynKeyGet",
              key: { kind: "strLit", value: f.name, type: STRING, loc: locOf(prop) },
              value: obj,
              type: DYN,
              loc: locOf(prop),
            },
            type: f.type,
            loc: locOf(prop),
          };
        } else {
          value = {
            kind: "recordGet",
            obj,
            shapeId: srcType.shapeId,
            field: f.name,
            type: f.type,
            loc: locOf(prop),
          };
        }
        // A liftable field widens into the target slot (arm wrap,
        // re-tag, nested reshape) — the same per-field rule the slot
        // coercion applies.
        if (lift) value = lowerer.applyWidthLift(lift, value, targetType, locOf(prop));
        if (conditionalNames.has(f.name)) {
          const conditionalDyn = conditionalFallback();
          if (conditionalDyn) return conditionalDyn;
          lowerer.unsupported(
            "SC1090",
            prop,
            `spread of '${f.name}' over an earlier conditional spread (the desugar keeps one entry per name — restructure so each name has one contributor)`,
          );
        }
        const at = fields.findIndex((x) => x.name === f.name);
        // A source field that can be absent copies only when present: an
        // absent one keeps the earlier contributor's value, or leaves the
        // target field absent.
        const canBeAbsent =
          (f.type.kind === "union" && lowerer.armTag(f.type.unionId, UNDEFINED_T) >= 0) ||
          (f.optional === true && f.type.kind === "dyn");
        if (canBeAbsent) {
          let present: IrExpr =
            obj.type.kind === "dyn"
              ? {
                  kind: "dynHasKey",
                  key: f.name,
                  value: obj,
                  type: BOOL,
                  loc: locOf(prop),
                }
              : lowerer.recordFieldPresent(obj, srcType.shapeId, f.name, locOf(prop));
          // A source field that can hold the undefined arm and a target
          // slot that cannot hold it: key presence alone would copy that
          // arm into the slot, and the narrowing past the present-test traps
          // on it. The copy takes the spread-override completion instead —
          // present means the source holds the field AND its value arm, so
          // an explicitly-undefined key keeps the earlier contributor, the
          // stance the union-source form below takes. A slot that admits
          // undefined itself (a promoted runtime-optional field, or a
          // target field already `T | undefined`) copies the arm as is:
          // there a present undefined replaces the earlier value, as Node
          // does.
          const narrowsUndefinedAway =
            !runtimeOptionalField &&
            f.type.kind === "union" &&
            lowerer.armTag(f.type.unionId, UNDEFINED_T) >= 0 &&
            targetType.kind !== "dyn" &&
            !(targetType.kind === "union" && lowerer.armTag(targetType.unionId, UNDEFINED_T) >= 0);
          if (obj.type.kind !== "dyn" && narrowsUndefinedAway && present.kind === "recordHas") {
            present = {
              kind: "logical",
              op: "&&",
              left: present,
              right: {
                kind: "unionIsTag",
                unionId: (f.type as IrType & { kind: "union" }).unionId,
                tag: lowerer.armTag((f.type as IrType & { kind: "union" }).unionId, UNDEFINED_T),
                negated: true,
                value: {
                  kind: "recordGet",
                  obj,
                  shapeId: srcType.shapeId,
                  field: f.name,
                  type: f.type,
                  loc: locOf(prop),
                },
                type: BOOL,
                loc: locOf(prop),
              },
              type: BOOL,
              loc: locOf(prop),
            };
          }
          const otherwise =
            at >= 0
              ? fields[at]!.value
              : lowerer.absentFieldValue(targetSlot(f.name, targetType), locOf(prop));
          if (otherwise) {
            value = {
              kind: "ternary",
              cond: present,
              then: value,
              else_: otherwise,
              type: targetType,
              loc: locOf(prop),
            };
          }
        }
        if (at >= 0) fields[at] = { name: f.name, value };
        else fields.push({ name: f.name, value });
      }
      continue;
    }
    if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
      // JS accessor entries carry no storage (narrowed away above); TS
      // accessors fill the shape's reserved closure slots — the getter
      // body lowers as an ordinary zero-arg closure invoked per property
      // READ, the setter as a one-arg closure invoked per WRITE
      // (fieldGetExpr/fieldSetStmt dispatch on the slots). Creating the
      // closures is side-effect-free, so their position among the data
      // fields' source-order evaluation is unobservable — exactly JS,
      // where accessor definitions evaluate nothing.
      if (isJsSourceFile(ts.getSourceFileOfNode(expr))) continue;
      const name = propNameText(lowerer, prop.name); // key-form-checked above
      const slotName = `${ts.isGetAccessorDeclaration(prop) ? "%get" : "%set"}:${name}`;
      const slotT = fieldTypes.get(slotName);
      if (!slotT || slotT.kind !== "func") {
        // The contextual shape stores a DATA value under this name
        // (`const p: { x: number } = { get x() {...} }` — tsc lets a
        // live accessor satisfy a data member): the slot would freeze
        // one getter answer where Node keeps the accessor live.
        if (fieldTypes.has(name)) {
          lowerer.unsupported(
            "SC1090",
            prop,
            `a get/set accessor satisfying the data property '${name}' of '${lowerer.fmt(type)}' (the record slot stores a plain value — Node would keep the accessor live through this type)`,
          );
        }
        shapeMismatch(prop);
      }
      const closure = lowerer.coerceInto(prop, lowerer.lowerLambda(prop), slotT);
      if (!typeEquals(closure.type, slotT)) lowerer.badType(prop, lowerer.typeOf(prop));
      fields.push({ name: slotName, value: closure });
      continue;
    }
    const name = propNameText(lowerer, prop.name!); // key-form-checked above
    let fieldType = fieldTypes.get(name);
    // An undeclared name against an index-signature shape is an OVERFLOW
    // entry (tsc typechecked it against the signature's value type);
    // against a plain shape it is the width mismatch it always was.
    // A GENERIC-callable member (a generic method `m<T>(x: T) {...}` or a
    // generic arrow/function-expression property): excluded from the
    // record shape (isGenericCallableMemberType — no single closure slot
    // can hold it), so the literal stores nothing for it. Pure
    // function-creating forms skip outright (creating a closure has no
    // side effects; calls resolve statically against this declaration);
    // a computed initializer would need its evaluation kept — fenced.
    if (!fieldType && !ts.isSpreadAssignment(prop)) {
      const memberSym = prop.name ? lowerer.checker.getSymbolAtLocation(prop.name) : undefined;
      const memberT = memberSym ? lowerer.checker.getTypeOfSymbol(memberSym) : undefined;
      if (memberT && isGenericCallableMemberType(memberT, lowerer.checker)) {
        const pureInit = (() => {
          if (ts.isMethodDeclaration(prop)) return true;
          if (ts.isShorthandPropertyAssignment(prop)) return true; // a pure read
          if (!ts.isPropertyAssignment(prop)) return false;
          let init: ts.Expression = prop.initializer;
          while (ts.isParenthesizedExpression(init)) init = init.expression;
          return ts.isArrowFunction(init) || ts.isFunctionExpression(init) || ts.isIdentifier(init);
        })();
        if (!pureInit) {
          lowerer.unsupported(
            "SC1090",
            prop,
            `generic-function-valued properties with computed initializers ('${name}' has no record slot — its evaluation would be dropped; bind the function to a top-level declaration instead)`,
          );
        }
        continue;
      }
    }
    if (!fieldType && !shape.indexValue) {
      shapeMismatch(prop);
    }

    let value: IrExpr;
    let valueNode: ts.Node = prop;
    const propDiagsBefore = lowerer.diags.length;
    try {
      if (ts.isPropertyAssignment(prop)) {
        valueNode = prop.initializer;
        // Fresh construction gets the field's destination before lowering
        // nested arrays, records, or conditional branches. Existing values
        // retain their runtime representation until the field coercion.
        let init: ts.Expression = prop.initializer;
        while (ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init))
          init = init.expression;
        value =
          fenceClosureProbe(lowerer, prop.initializer, fieldType, () =>
            lowerer.lowerExpr(prop.initializer),
          ) ??
          // A nested literal keeps fields it widened for missing-element
          // reads; the field promotion below adopts that layout.
          (fieldType?.kind === "record" &&
          ts.isObjectLiteralExpression(init) &&
          init.properties.nodes.length > 0
            ? (() => {
                const nested = lowerer.lowerObjectLiteral(init, fieldType);
                return lowerer.isRuntimeOptionalRecordVariant(nested.type, fieldType)
                  ? nested
                  : lowerer.coerceInto(init, nested, fieldType);
              })()
            : null) ??
          (fieldType !== undefined &&
          (ts.isArrayLiteralExpression(init) ||
            ts.isObjectLiteralExpression(init) ||
            ts.isConditionalExpression(init))
            ? lowerer.lowerExprExpecting(prop.initializer, fieldType)
            : lowerer.lowerAtSlot(prop.initializer, fieldType ?? shape.indexValue));
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        value = lowerer.lowerShorthandValue(prop);
      } else if (ts.isMethodDeclaration(prop)) {
        // The method is a plain function-valued field. Its `this` is the
        // receiver of the call that runs it — the object for `o.m()`, the
        // first argument of `call`/`apply`/`Reflect.apply`, none for a bare
        // call of the extracted value — so the body reads the call's
        // receiver like any function with its own `this`
        // (member-call-receivers.ts passes the holder to a member call).
        const method = (): IrExpr => lowerer.lowerLambda(prop, true);
        value = fenceClosureProbe(lowerer, prop, fieldType, method) ?? method();
      } else {
        lowerer.unsupported(
          "SC1090",
          prop,
          `syntax '${ts.syntaxKindName((prop as ts.Node).kind)}'`,
        );
      }
    } catch (err) {
      // A member VALUE a JS file cannot lower (a namespace object in an
      // export aggregate — the sharedWithCli `errors` member): the
      // member NARROWS AWAY like a CJS export-table accessor entry —
      // the diagnostics defer to the runtime-fence ledger, the shape
      // drops the field, and each READ of it meets its own per-site
      // fence. Pure member forms only (identifier/shorthand reads);
      // TypeScript, probe mode, and ICEs keep the poison.
      const pureMember =
        ts.isShorthandPropertyAssignment(prop) ||
        (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer));
      if (
        !(err instanceof PoisonError) ||
        !pureMember ||
        !isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
        lowerer.diagSink !== null ||
        lowerer.diags.length <= propDiagsBefore ||
        lowerer.diags.slice(propDiagsBefore).some((d) => d.code === "SC9001")
      ) {
        throw err;
      }
      for (const d of lowerer.diags.splice(propDiagsBefore)) lowerer.runtimeFences.push(d);
      droppedNames.add(name);
      continue;
    }
    if (!fieldType) {
      // Overflow entry: the value flows into the index signature's value
      // slot — dyn slots take a dyn conversion (dynFrom), typed slots the
      // ordinary coercion path. Later duplicates override (map semantics
      // are last-write-wins already; a duplicate literal key is a tsc
      // error anyway).
      const slotted = lowerer.intoIndexValueSlot(value, shape.indexValue!, valueNode);
      fields.push({ name, value: slotted, overflow: true });
      continue;
    }
    // A nested literal whose own fields widened for missing-element reads
    // keeps that layout in its parent field too. A checked-dynamic
    // dictionary read that the checker calls present can still answer a
    // missing key at run time, so the field keeps the undefined arm: JSON
    // drops the member and a probe observes it, as Node does.
    const checkedReadField =
      fieldType !== undefined &&
      value.type.kind === "dyn" &&
      isCheckedDictionaryReadNode(lowerer, valueNode)
        ? lowerer.runtimeOptionalType(fieldType)
        : null;
    const promotedField = fieldType
      ? (checkedReadField ??
        lowerer.runtimeOptionalWidening(value.type, fieldType) ??
        (lowerer.isRuntimeOptionalRecordVariant(value.type, fieldType) ? value.type : null))
      : null;
    if (promotedField && fieldType) {
      type = lowerer.runtimeOptionalRecordField(type, name, promotedField);
      if (type.kind === "record") shape = lowerer.shapes.get(type.shapeId)!;
      fieldTypes.set(name, promotedField);
      fieldType = promotedField;
    }
    value = lowerer.coerceInto(valueNode, value, fieldType); // union-typed fields wrap arm values
    if (!typeEquals(value.type, fieldType)) lowerer.badType(valueNode, lowerer.typeOf(valueNode));
    // An explicit property overrides a spread-copied field: JS
    // last-write-wins. The entry moves to the END so explicit property
    // values keep their source-order evaluation among themselves. A
    // conditional-spread entry cannot be overridden (its ternary IS the
    // spread's evaluation; splicing it out would drop that).
    if (conditionalNames.has(name)) {
      const conditionalDyn = conditionalFallback();
      if (conditionalDyn) return conditionalDyn;
      lowerer.unsupported(
        "SC1090",
        prop,
        `'${name}' after a conditional spread of the same name (the desugar keeps one entry per name — restructure so each name has one contributor)`,
      );
    }
    const at = fields.findIndex((x) => x.name === name);
    if (at >= 0) fields.splice(at, 1);
    fields.push({ name, value });
    orderSegments.push({ kind: "key", name, definite: true });
    widthSegments.push({ kind: "key", name });
  }
  // Optional fields may be omitted: the field holds its absent state.
  // tsc rejects omission of required fields before lowering.
  // A REQUIRED missing field keeps the shape-mismatch rejection (possible
  // through `as`: the cast smuggles a narrower literal past freshness).
  if (droppedNames.size > 0) {
    const narrowed = shape.fields.filter((f) => !droppedNames.has(f.name));
    const narrowedId = lowerer.shapes.intern(
      narrowed.map((f) => ({ ...f })),
      false,
      shape.indexValue,
    );
    type = { kind: "record", shapeId: narrowedId };
    shape = lowerer.shapes.get(narrowedId)!;
  }
  if (fields.filter((f) => !f.overflow).length !== shape.fields.length) {
    const provided = new Set(fields.filter((f) => !f.overflow).map((f) => f.name));
    for (const f of shape.fields) {
      if (provided.has(f.name)) continue;
      const absent = omittedFieldValue(lowerer, f, loc);
      if (!absent) shapeMismatch(expr); // only optional and 'unknown' fields may be omitted
      fields.push({ name: f.name, value: absent });
    }
  }
  const result: IrExpr = lowerer.keyOrder.literal(
    { kind: "recordLit", fields, type, loc },
    orderSegments,
  );
  if (
    !widthBlocked &&
    spreadStmts.length > 0 &&
    type.kind === "record" &&
    recordMayKeepSource(lowerer, type)
  )
    lowerer.keyOrder.width(result, widthSegments, widthDrops || widthDynSource);
  return spreadStmts.length === 0
    ? result
    : { kind: "seqExpr", stmts: spreadStmts, result, type, loc };
}

/** A spread source whose stored union holds several record arms while the
 * checker narrowed this site to fewer (`if (b?.type === "tool") ({ ...b })`
 * on an element read, or a type predicate's arm): extract the narrowed
 * value through the CHECKED narrowing, so every arm the checker excludes,
 * including a hidden absence arm, throws the catchable TypeError instead of
 * being copied. Null when the stored union has at most one record arm (the
 * present-test desugar owns that case), when the site type is not a
 * narrowing of the stored union, or in JavaScript files. */
function checkedSpreadSource(lowerer: Lowerer, node: ts.Expression, stored: IrExpr): IrExpr | null {
  if (stored.type.kind === "dyn") return checkedDynamicSpreadSource(lowerer, node, stored);
  if (stored.type.kind !== "union") return null;
  if (isJsSourceFile(ts.getSourceFileOfNode(node))) return null;
  const def = lowerer.unions.get(stored.type.unionId);
  if (!def) return null;
  if (def.arms.filter((arm) => arm.kind === "record").length < 2)
    return narrowedRecordSpreadSource(lowerer, node, stored);
  const site = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (!site || typeEquals(site, stored.type)) return null;
  const loc = stored.loc;
  if (site.kind === "record") {
    if (lowerer.armTag(stored.type.unionId, site) < 0) return null;
    const helper = lowerer.narrowedArmHelper(stored.type.unionId, site, loc);
    return helper ? lowerer.checkedNarrowCall(helper, stored, site, loc) : null;
  }
  if (site.kind !== "union") return null;
  const helper = lowerer.narrowedRetagHelper(node, stored.type.unionId, site.unionId, loc);
  return helper ? { kind: "call", callee: helper, args: [stored], type: site, loc } : null;
}

/** A checked-dynamic spread source that the checker types as one record
 * beside unit arms (`x?.list && { list: x.list }` where `x` is held as a
 * checked-dynamic value, so the `&&` is one too): the value enters that
 * type through the checked conversion. The present-test desugar then
 * spreads the record and copies nothing for undefined or null, as
 * JavaScript does, and a value the type excludes throws the catchable
 * TypeError. Null in JavaScript files, and where the type has no checked
 * conversion (the spread keeps its refusal). */
function checkedDynamicSpreadSource(
  lowerer: Lowerer,
  node: ts.Expression,
  stored: IrExpr,
): IrExpr | null {
  if (isJsSourceFile(ts.getSourceFileOfNode(node))) return null;
  const site = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (site?.kind !== "union") return null;
  const arms = lowerer.unions.get(site.unionId)?.arms ?? [];
  if (
    arms.filter((arm) => arm.kind === "record").length !== 1 ||
    !arms.every((arm) => arm.kind === "record" || isUnitType(arm)) ||
    lowerer.dynCheckBlocker(site) !== null
  )
    return null;
  return lowerer.coerceInto(node, stored, site);
}

/** A spread source whose stored union holds one record arm beside arms
 * that are neither records nor units (`string | { source: string }`), where
 * the checker narrowed this site to the record (`typeof x === "string" ? s
 * : { ...x, source: s }`): re-tag the value into the record beside the
 * stored unit arms, so the present-test desugar spreads the record and
 * copies nothing for `undefined` or `null`, as JavaScript does, and an arm
 * the checker excluded throws the catchable TypeError. Null when the stored
 * union has no such arm (the desugar already owns it), or when the site
 * type is not that record, alone or beside unit arms. */
function narrowedRecordSpreadSource(
  lowerer: Lowerer,
  node: ts.Expression,
  stored: IrExpr,
): IrExpr | null {
  if (stored.type.kind !== "union") return null;
  const fromId = stored.type.unionId;
  const def = lowerer.unions.get(fromId);
  if (!def) return null;
  const excluded = new Set<number>();
  def.arms.forEach((arm, tag) => {
    if (arm.kind !== "record" && !isUnitType(arm)) excluded.add(tag);
  });
  if (excluded.size === 0) return null;
  // The site names the record, alone or beside unit arms the checker kept
  // (`string | Rec | undefined` after the string left).
  const site = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (!site) return null;
  const siteArms = site.kind === "union" ? (lowerer.unions.get(site.unionId)?.arms ?? []) : [site];
  const record = siteArms.find((arm) => arm.kind === "record");
  if (
    record === undefined ||
    !siteArms.every(
      (arm) => (isUnitType(arm) || typeEquals(arm, record)) && lowerer.armTag(fromId, arm) >= 0,
    )
  )
    return null;
  const units = def.arms.filter((arm) => isUnitType(arm));
  const loc = stored.loc;
  if (units.length === 0) {
    const helper = lowerer.narrowedArmHelper(fromId, record, loc);
    return helper ? lowerer.checkedNarrowCall(helper, stored, record, loc) : null;
  }
  const to: IrType = {
    kind: "union",
    unionId: lowerer.unions.intern(sortArms([record, ...units])),
  };
  const helper = lowerer.unionRetagHelper(fromId, to.unionId, loc, excluded);
  return helper ? { kind: "call", callee: helper, args: [stored], type: to, loc } : null;
}

/** The field type is an array, or a union with exactly one array arm. */
function singleArrayArm(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "array") return true;
  if (type.kind !== "union") return false;
  const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
  return arms.filter((arm) => arm.kind === "array").length === 1;
}

function isEmptyArrayLiteral(node: ts.Node): boolean {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return ts.isArrayLiteralExpression(inner) && inner.elements.nodes.length === 0;
}

/** A conditional spread whose arms both carry keys, each arm a plain
 * record: the test, the arms (true first), and their record types. */
interface TwoArmedSpread {
  node: ts.ConditionalExpression;
  nodes: readonly ts.Expression[];
  arms: readonly IrType[];
}

/** `...(c ? a : b)` as a TwoArmedSpread, or null when a desugar already
 * expresses the conditional (one arm empty) or an arm is not a plain
 * record (a nested conditional, an index signature, a tuple, accessors). */
function twoArmedSpreadOf(lowerer: Lowerer, expr: ts.Expression): TwoArmedSpread | null {
  if (conditionalSpreadOf(expr) !== "unsupported") return null;
  if (conditionalRecordSpreadOf(lowerer, expr) !== null) return null;
  let node: ts.Expression = expr;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isConditionalExpression(node)) return null;
  const nodes: ts.Expression[] = [];
  const arms: IrType[] = [];
  for (const branch of [node.whenTrue, node.whenFalse]) {
    let arm: ts.Expression = branch;
    while (ts.isParenthesizedExpression(arm)) arm = arm.expression;
    const type = armRecordType(lowerer, arm);
    if (type === null) return null;
    const shape = lowerer.shapes.get(type.shapeId);
    if (!shape || shape.indexValue || shape.tuple || shapeHasAccessorSlots(shape)) return null;
    nodes.push(arm);
    arms.push(type);
  }
  return { node, nodes, arms };
}

/** The record a conditional arm spreads: its own mapped type, or for a fresh
 * literal the checker context makes a checked-dynamic value (the enclosing
 * literal sits in an unknown-valued record slot) the record its plain
 * properties write. Null for any other arm. */
function armRecordType(lowerer: Lowerer, arm: ts.Expression): (IrType & { kind: "record" }) | null {
  const own = lowerer.mapTypeOf(lowerer.typeOf(arm));
  if (own?.kind === "record") return own;
  if (own?.kind !== "dyn" || !ts.isObjectLiteralExpression(arm)) return null;
  const fields = new Map<string, IrType>();
  for (const prop of arm.properties.nodes) {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return null;
    const name = propertyKeyText(prop.name);
    if (name === null) return null;
    const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
    const type = lowerer.mapTypeOf(lowerer.typeOf(value));
    if (!type || isUnitType(type) || type.kind === "void") return null;
    fields.set(name, type);
  }
  const order = [...fields.keys()];
  const shapeId = lowerer.shapes.intern(
    [...order].sort().map((name) => ({ name, type: fields.get(name)! })),
    false,
    undefined,
    order,
  );
  return { kind: "record", shapeId };
}

/** The literal values a conditional arm's own last writer gives `field`;
 * null when the arm is not a fresh literal or does not write it plainly. */
function armLiteralValues(
  lowerer: Lowerer,
  arm: ts.Expression,
  field: string,
): ReturnType<typeof literalValues> {
  if (!ts.isObjectLiteralExpression(arm)) return null;
  for (let i = arm.properties.nodes.length - 1; i >= 0; i--) {
    const prop = arm.properties.nodes[i]!;
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return null;
    if (ts.isComputedPropertyName(prop.name) && literalComputedKey(lowerer, prop.name) === null)
      return null;
    if (propNameText(lowerer, prop.name) !== field) continue;
    return ts.isPropertyAssignment(prop)
      ? literalValues(lowerer.typeOf(prop.initializer))
      : literalValues(lowerer.typeOf(prop.name));
  }
  return null;
}

/** `{ ...u, k: v }` where the spread source `u` is a union of records (and
 * unit arms): TypeScript types the literal as the union of one spread per
 * source arm, so it is built that way. The source evaluates once into a
 * hidden local; a tag dispatch builds the running arm's literal with that
 * arm as the source, at the destination arm chosen for it:
 *   1. the arms the discriminant's last writer selects (an explicit
 *      property, or the source arm when it carries the field);
 *   2. among those, the source arm itself (`{ ...command, id }`);
 *   3. else the one arm whose keys are exactly the keys the literal writes.
 * Every key a contributor may write must be a field of the destination:
 * the record path's width copy would drop the others, and Node keeps them.
 * So a genuine merge (`{ ...http, ...patch }` where `patch` may carry a
 * stdio-only key) stays refused. A stored source the checker narrowed
 * converts through the checked re-tag first, so an excluded arm (a hidden
 * absence arm included) throws the catchable TypeError.
 *
 * `{ k: v, ...(c ? { a } : { b }) }`, a conditional whose arms both carry
 * keys, is the same literal with the arm chosen by the test instead of a
 * stored tag: the test evaluates, then the taken arm's literal builds with
 * that arm's record as the source, so its values evaluate at the spread's
 * own position. Its destination must also complete every field the arm
 * leaves unwritten as absent and take each of the arm's values.
 *
 * Null when the literal is not this shape, before anything is lowered
 * except the source; the caller keeps its refusal. */
function lowerDistributedUnionSpread(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  mapped: IrType | null,
): IrExpr | null {
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  if (mapped?.kind !== "union") return null;
  const target = lowerer.unions.get(mapped.unionId);
  if (!target) return null;
  const props = expr.properties.nodes;
  // The plan below names every key the literal writes, per arm. A key
  // decided at run time is in no arm's field list.
  if (
    props.some(
      (prop) =>
        !ts.isSpreadAssignment(prop) &&
        prop.name !== undefined &&
        ts.isComputedPropertyName(prop.name) &&
        literalComputedKey(lowerer, prop.name) === null,
    )
  )
    return null;
  // Exactly one distributed source: a plain spread whose checker type maps
  // to a union of records and unit arms. Several would be a product.
  let spreadIndex = -1;
  let srcNode: ts.Expression | null = null;
  let conditional: TwoArmedSpread | null = null;
  for (let i = 0; i < props.length; i++) {
    const prop = props[i]!;
    if (!ts.isSpreadAssignment(prop)) continue;
    const twoArmed = twoArmedSpreadOf(lowerer, prop.expression);
    if (
      twoArmed === null &&
      (conditionalSpreadOf(prop.expression) !== null ||
        andSpreadOf(lowerer, prop.expression) !== null ||
        conditionalRecordSpreadOf(lowerer, prop.expression) !== null)
    )
      continue;
    let node: ts.Expression = prop.expression;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (twoArmed === null && lowerer.mapTypeOf(lowerer.typeOf(node))?.kind !== "union") continue;
    if (srcNode !== null) return null;
    spreadIndex = i;
    srcNode = node;
    conditional = twoArmed;
  }
  if (srcNode === null) return null;
  const site = srcNode;
  // The source evaluates before the dispatch, so everything written before
  // it must be free of effects. When the source itself may have effects, an
  // earlier property may also not read a value they could change: those
  // properties must be constants. Of a conditional only the test evaluates
  // ahead: its arms build in the dispatch.
  const sourcePure = pureKeyExpr(lowerer, conditional ? conditional.node.condition : site);
  for (const prop of props.slice(0, spreadIndex)) {
    if (
      conditional !== null &&
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
    ) {
      // A two-armed conditional's arms build inside the dispatch, after
      // every earlier property; an earlier initializer is lowered once
      // into a hidden local before the condition (spreadOnceBindings), so
      // its effects run in source order exactly once.
      continue;
    }
    if (sourcePure && ts.isShorthandPropertyAssignment(prop)) continue;
    if (
      ts.isPropertyAssignment(prop) &&
      (sourcePure
        ? pureKeyExpr(lowerer, prop.initializer)
        : constantInitializer(lowerer, prop.initializer))
    )
      continue;
    return null;
  }
  const siteType = conditional ? null : lowerer.mapTypeOf(lowerer.typeOf(site));
  const siteDef = siteType?.kind === "union" ? lowerer.unions.get(siteType.unionId) : undefined;
  if (!conditional) {
    if (!siteDef || !siteDef.arms.every((arm) => arm.kind === "record" || isUnitType(arm)))
      return null;
  }
  const sourceArms: readonly IrType[] = conditional ? conditional.arms : siteDef!.arms;
  const discField = target.discriminant?.field;
  // The discriminant values the literal's LAST writer of that field gives
  // this source arm; null when unknown.
  const discriminantOf = (tag: number, arm: IrType): ReturnType<typeof literalValues> => {
    if (discField === undefined) return null;
    for (let i = props.length - 1; i >= 0; i--) {
      const prop = props[i]!;
      if (i === spreadIndex) {
        if (arm.kind !== "record") continue;
        if (!lowerer.shapes.get(arm.shapeId)?.fields.some((f) => f.name === discField)) continue;
        if (conditional) return armLiteralValues(lowerer, conditional.nodes[tag]!, discField);
        const own = siteDef!.discriminant;
        return own?.field === discField
          ? (own.cases.find((c) => c.tag === tag)?.values ?? null)
          : null;
      }
      if (ts.isSpreadAssignment(prop)) return null;
      if (
        (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
        propNameText(lowerer, prop.name) === discField
      )
        return ts.isPropertyAssignment(prop)
          ? literalValues(lowerer.typeOf(prop.initializer))
          : literalValues(lowerer.typeOf(prop.name));
    }
    return null;
  };
  // Every key some contributor may write for this source arm; null when a
  // contributor has no fixed key set (an index signature, a non-record).
  const writtenKeys = (arm: IrType): Set<string> | null => {
    const names = new Set<string>();
    for (let i = 0; i < props.length; i++) {
      const prop = props[i]!;
      if (ts.isSpreadAssignment(prop)) {
        let node: ts.Expression = prop.expression;
        while (ts.isParenthesizedExpression(node)) node = node.expression;
        const t = i === spreadIndex ? arm : lowerer.mapTypeOf(lowerer.typeOf(node));
        if (t !== null && isUnitType(t)) continue;
        if (t?.kind !== "record") return null;
        const shape = lowerer.shapes.get(t.shapeId);
        if (!shape || shape.indexValue || shape.tuple) return null;
        for (const f of shape.fields) names.add(f.name);
      } else if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
        names.add(propNameText(lowerer, prop.name));
      } else {
        return null;
      }
    }
    return names;
  };
  const destinationOf = (tag: number, arm: IrType): (IrType & { kind: "record" }) | null => {
    const keys = writtenKeys(arm);
    if (keys === null) return null;
    let candidates = target.arms
      .map((a, t) => ({ a, t }))
      .filter((c): c is { a: IrType & { kind: "record" }; t: number } => c.a.kind === "record")
      .filter((c) => {
        const fields = lowerer.shapes.get(c.a.shapeId)!.fields;
        return [...keys].every((k) => fields.some((f) => f.name === k));
      });
    const values = discriminantOf(tag, arm);
    if (values && values.length > 0 && target.discriminant) {
      const cases = target.discriminant.cases;
      candidates = candidates.filter((c) =>
        (cases.find((k) => k.tag === c.t)?.values ?? []).some((v) => values.includes(v)),
      );
    }
    if (conditional && arm.kind === "record") {
      // The arm's own keys and types are known here (a stored union's arms
      // are the checker's, which the rules above already match): keep the
      // destinations that complete every unwritten field as absent and
      // take each value the arm writes last.
      const written = lowerer.shapes.get(arm.shapeId)!.fields;
      const later = new Set<string>();
      for (const prop of props.slice(spreadIndex + 1))
        if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
          later.add(propNameText(lowerer, prop.name));
      candidates = candidates.filter((c) => {
        const fields = lowerer.shapes.get(c.a.shapeId)!.fields;
        return (
          fields.every(
            (f) =>
              keys.has(f.name) ||
              f.optional === true ||
              (f.type.kind === "union" && lowerer.armTag(f.type.unionId, UNDEFINED_T) >= 0),
          ) &&
          written.every((w) => {
            if (later.has(w.name)) return true;
            const slot = fields.find((f) => f.name === w.name)!.type;
            return typeEquals(w.type, slot) || lowerer.widthLiftPlan(w.type, slot) !== null;
          })
        );
      });
    }
    if (candidates.length === 1) return candidates[0]!.a;
    if (arm.kind === "record") {
      const same = candidates.find((c) => c.a.shapeId === arm.shapeId);
      if (same) return same.a;
    }
    const exactKeys = candidates.filter(
      (c) => lowerer.shapes.get(c.a.shapeId)!.fields.length === keys.size,
    );
    return exactKeys.length === 1 ? exactKeys[0]!.a : null;
  };
  // Plan every arm before lowering anything.
  const plan: { tag: number; arm: IrType; destination: IrType & { kind: "record" } }[] = [];
  for (let tag = 0; tag < sourceArms.length; tag++) {
    const arm = sourceArms[tag]!;
    const destination = destinationOf(tag, arm);
    if (destination === null) return null;
    // An index-signature or tuple destination takes the conditional's own
    // paths, which would evaluate the test again.
    const layout = lowerer.shapes.get(destination.shapeId);
    if (conditional && (!layout || layout.indexValue || layout.tuple)) return null;
    plan.push({ tag, arm, destination });
  }
  const loc = locOf(expr);
  if (conditional) {
    // Both arms re-lower the WHOLE literal, so an earlier property with
    // effects would run once per arm. Bind each such initializer once, in
    // source order, before the condition; the arm builds then read the
    // bound value (spreadOnceBindings) instead of re-lowering it.
    const boundStmts: IrStmt[] = [];
    const boundNodes: ts.Expression[] = [];
    // EVERY earlier property evaluates once, in source order, before the
    // condition. Binding only the effectful ones would reorder the rest:
    // an identifier or field read would run after a later property's
    // effects, where JavaScript reads it before them.
    for (const prop of props.slice(0, spreadIndex)) {
      const node: ts.Expression | null = ts.isPropertyAssignment(prop)
        ? prop.initializer
        : ts.isShorthandPropertyAssignment(prop)
          ? (prop.name as ts.Expression)
          : null;
      if (node === null) continue;
      const value = lowerer.lowerExpr(node);
      const held = lowerer.declareHiddenLocal("%spreadOnce", value.type);
      boundStmts.push({ kind: "varDecl", localId: held.id, init: value, loc: value.loc });
      lowerer.spreadOnceBindings.set(node, varRef(held.id, value.type, value.loc));
      boundNodes.push(node);
    }
    try {
      const cond = lowerer.lowerCondition(conditional.node.condition);
      const built: IrExpr[] = [];
      for (const { tag, arm, destination } of plan) {
        const armNode = conditional.nodes[tag]!;
        // A fresh arm builds at its own type: its checker context is the
        // enclosing literal's, which one arm need not complete.
        const armValue = ts.isObjectLiteralExpression(armNode)
          ? lowerObjectLiteral(lowerer, armNode, arm as IrType & { kind: "record" }, true)
          : lowerer.lowerExpr(armNode);
        if (!typeEquals(armValue.type, arm)) return null;
        lowerer.spreadArmOverrides.set(site, armValue);
        let whole: IrExpr;
        try {
          whole = lowerObjectLiteral(lowerer, expr, destination, true);
        } finally {
          lowerer.spreadArmOverrides.delete(site);
        }
        const wrapped = lowerer.coerceToExpected(whole, mapped);
        if (!typeEquals(wrapped.type, mapped)) return null;
        built.push(wrapped);
      }
      const result: IrExpr = {
        kind: "ternary",
        cond,
        then: built[0]!,
        else_: built[1]!,
        type: mapped,
        loc,
      };
      return boundStmts.length === 0
        ? result
        : { kind: "seqExpr", stmts: boundStmts, result, type: mapped, loc };
    } finally {
      for (const node of boundNodes) lowerer.spreadOnceBindings.delete(node);
    }
  }
  if (siteType?.kind !== "union") return null;
  let source = lowerer.lowerExpr(site);
  if (source.type.kind === "union" && !typeEquals(source.type, siteType)) {
    const helper = lowerer.narrowedRetagHelper(
      site,
      source.type.unionId,
      siteType.unionId,
      source.loc,
    );
    if (helper)
      source = { kind: "call", callee: helper, args: [source], type: siteType, loc: source.loc };
  }
  if (!typeEquals(source.type, siteType)) return null;
  const saved = lowerer.declareHiddenLocal("%spreadArms", siteType);
  const ref = varRef(saved.id, siteType, loc);
  let result: IrExpr | null = null;
  for (let i = plan.length - 1; i >= 0; i--) {
    const { tag, arm, destination } = plan[i]!;
    const armValue: IrExpr =
      arm.kind === "record"
        ? { kind: "unionNarrow", value: ref, unionId: siteType.unionId, tag, type: arm, loc }
        : {
            kind: "recordLit",
            fields: [],
            type: { kind: "record", shapeId: lowerer.shapes.intern([]) },
            loc,
          };
    lowerer.spreadArmOverrides.set(site, armValue);
    let built: IrExpr;
    try {
      built = lowerObjectLiteral(lowerer, expr, destination, true);
    } finally {
      lowerer.spreadArmOverrides.delete(site);
    }
    const wrapped = lowerer.coerceToExpected(built, mapped);
    if (!typeEquals(wrapped.type, mapped)) return null;
    result =
      result === null
        ? wrapped
        : {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              value: ref,
              unionId: siteType.unionId,
              tag,
              negated: false,
              type: BOOL,
              loc,
            },
            then: wrapped,
            else_: result,
            type: mapped,
            loc,
          };
  }
  if (result === null) return null;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: saved.id, init: source, loc }],
    result,
    type: mapped,
    loc,
  };
}

/** `{ ...a, ...b }` over union-typed sources that lowerDistributedUnionSpread
 * declined: no single destination arm holds every key the contributors may
 * write (`provider-composer`'s two all-optional compat unions, an aggregate
 * config merged from a http|stdio union plus a patch naming both). Node
 * builds ONE plain object: each source's own enumerable keys copy in source
 * order (later writers win), then the explicit fields write in their own
 * positions. Build exactly that object — the checked-dynamic literal — and
 * validate it into the declared union at the slot. The value keeps its
 * runtime keys (reflection, JSON, and inspection see what Node sees); a
 * value the union cannot hold throws the catchable TypeError at the
 * conversion instead of being reinterpreted as one arm.
 *
 * Null when the shape is not the SC2003 one (no union-typed spread source),
 * when the build must not demote (inside a capture buffer, or under
 * `--tier=static-only`, which keeps today's refusal), or when the union has
 * no checked extraction. The caller then keeps its refusal. */
function lowerUnionSpreadMergeDyn(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  target: IrType & { kind: "union" },
): IrExpr | null {
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  const spreadsUnion = expr.properties.nodes.some((prop) => {
    if (!ts.isSpreadAssignment(prop)) return false;
    let node: ts.Expression = prop.expression;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "union";
  });
  if (!spreadsUnion) return null;
  if (lowerer.tierMode !== "auto" || lowerer.diagSink !== null) return null;
  if (
    !canDynCheckTo(
      target,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    return null;
  return lowerer.coerceToExpected(lowerDynObjectLiteral(lowerer, expr), target);
}

/** A union of plain records can preserve its existing variant while
 * replacing shared fields. Dispatch before constructing the copy: only
 * the selected arm evaluates overrides, and recordClone snapshots fields
 * before an override can mutate the original. Nested references retain
 * their identity. Changing a discriminator or adding variant-specific
 * fields needs a different result layout and stays on the ordinary path. */
function lowerUnionRecordClone(lowerer: Lowerer, expr: ts.ObjectLiteralExpression): IrExpr | null {
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  const spread = expr.properties.nodes[0];
  if (!spread || !ts.isSpreadAssignment(spread)) return null;
  let sourceNode = spread.expression;
  while (ts.isParenthesizedExpression(sourceNode) || ts.isSatisfiesExpression(sourceNode))
    sourceNode = sourceNode.expression;
  // Conditional spreads construct optional keys, including the empty arm.
  // Their dedicated lowering owns that layout rather than a union clone.
  if (ts.isConditionalExpression(sourceNode)) return null;
  const sourceType = lowerer.mapTypeOf(lowerer.typeOf(spread.expression));
  if (sourceType?.kind !== "union") return null;
  const def = lowerer.unions.get(sourceType.unionId);
  if (!def || def.arms.length < 2 || !def.arms.every((arm) => arm.kind === "record")) return null;
  const props: (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[] = [];
  const names: string[] = [];
  for (const prop of expr.properties.nodes.slice(1)) {
    if (
      (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) ||
      propertyKeyText(prop.name) === null
    )
      return null;
    const name = propertyKeyText(prop.name)!;
    if (names.includes(name) || name === def.discriminant?.field || name === "__proto__")
      return null;
    props.push(prop);
    names.push(name);
  }
  for (const arm of def.arms) {
    if (arm.kind !== "record") return null;
    const shape = lowerer.shapes.get(arm.shapeId);
    if (
      !shape ||
      shape.indexValue ||
      shape.tuple ||
      shapeHasAccessorSlots(shape) ||
      !names.every((name) => shape.fields.some((field) => field.name === name))
    )
      return null;
    for (let index = 0; index < props.length; index++) {
      const prop = props[index]!;
      const node = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
      const fieldType = shape.fields.find((field) => field.name === names[index])!.type;
      // An empty array literal (`content: []`, typed `never[]`) builds a
      // fresh array of each arm's own element type.
      if (isEmptyArrayLiteral(node) && singleArrayArm(lowerer, fieldType)) continue;
      const valueType = lowerer.mapTypeOf(lowerer.typeOf(node));
      const lift = valueType ? lowerer.widthLiftPlan(valueType, fieldType) : null;
      // The inferred result must retain an override's own fields and
      // aliases. A structural copy into the source field's narrower shape
      // would reshape an unannotated spread expression without a
      // diagnostic.
      if (!lift) return null;
      if (lift.how === "retag" && valueType?.kind === "union" && fieldType.kind === "union") {
        const from = lowerer.unions.get(valueType.unionId);
        const to = lowerer.unions.get(fieldType.unionId);
        const plan =
          from && to
            ? planUnionRetag(
                from,
                to,
                (id) => lowerer.shapes.get(id),
                (source, target) => lowerer.widthLiftPlan(source, target),
              )
            : null;
        if (
          !plan ||
          !plan.every((arm) =>
            arm.kind === "direct"
              ? arm.route.lift.how === "copy" || arm.route.lift.how === "upcast"
              : arm.kind === "discriminant" &&
                arm.routes.every(
                  (route) => route.lift.how === "copy" || route.lift.how === "upcast",
                ),
          )
        )
          return null;
      } else if (lift.how !== "copy" && lift.how !== "wrap" && lift.how !== "upcast") return null;
    }
  }
  let source = lowerer.lowerExpr(spread.expression);
  // Hidden runtime absence must never be mistaken for a record payload.
  // An earlier guard can remove that arm; an unguarded optional spread
  // still needs a destination able to represent the empty copy.
  if (
    !typeEquals(source.type, sourceType) &&
    source.type.kind === "union" &&
    ts.isIdentifier(spread.expression)
  ) {
    const local = lowerer.resolveLocal(spread.expression);
    const symbol = lowerer.resolveValueSymbol(spread.expression);
    const captured = local?.boxed === true || (symbol && lowerer.ctx.captureBySymbol.has(symbol));
    if (
      local &&
      !captured &&
      !lowerer.runtimeOptionalLocals.has(lowerer.runtimeOptionalRootOf(local))
    ) {
      const helper = lowerer.narrowedRetagHelper(
        spread.expression,
        source.type.unionId,
        sourceType.unionId,
        source.loc,
      );
      if (helper)
        source = {
          kind: "call",
          callee: helper,
          args: [source],
          type: sourceType,
          loc: source.loc,
        };
    }
  }
  // Any other source (a capture, a runtime-optional binding, a member
  // read) converts through the same checked re-tag: the arms the site's
  // checker type excludes, a hidden absence arm included, throw the
  // catchable TypeError instead of being cloned.
  if (!typeEquals(source.type, sourceType) && source.type.kind === "union") {
    const helper = lowerer.narrowedRetagHelper(
      spread.expression,
      source.type.unionId,
      sourceType.unionId,
      source.loc,
    );
    if (helper)
      source = { kind: "call", callee: helper, args: [source], type: sourceType, loc: source.loc };
  }
  if (!typeEquals(source.type, sourceType)) {
    lowerer.unsupported(
      "SC1090",
      spread,
      "a union record clone whose stored source still includes absence",
    );
  }
  const loc = locOf(expr);
  const saved = lowerer.declareHiddenLocal("%unionClone", sourceType);
  const ref = varRef(saved.id, sourceType, loc);
  let result: IrExpr | null = null;
  for (let tag = def.arms.length - 1; tag >= 0; tag--) {
    const arm = def.arms[tag]!;
    if (arm.kind !== "record") throw new InternalCompilerError("union clone arm is not a record");
    const shape = lowerer.shapes.get(arm.shapeId)!;
    const overrides: { name: string; value: IrExpr }[] = [];
    for (let index = 0; index < props.length; index++) {
      const prop = props[index]!;
      const name = names[index]!;
      const fieldType = shape.fields.find((field) => field.name === name)!.type;
      const value = ts.isPropertyAssignment(prop)
        ? lowerer.lowerExprExpecting(prop.initializer, fieldType)
        : lowerer.coerceInto(prop, lowerer.lowerShorthandValue(prop), fieldType);
      overrides.push({ name, value });
    }
    const clone: IrExpr = {
      kind: "recordClone",
      source: { kind: "unionNarrow", value: ref, unionId: sourceType.unionId, tag, type: arm, loc },
      overrides,
      type: arm,
      loc,
    };
    const wrapped: IrExpr = {
      kind: "unionWrap",
      value: clone,
      unionId: sourceType.unionId,
      tag,
      type: sourceType,
      loc,
    };
    result =
      result === null
        ? wrapped
        : {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              value: ref,
              unionId: sourceType.unionId,
              tag,
              negated: false,
              type: BOOL,
              loc,
            },
            then: wrapped,
            else_: result,
            type: sourceType,
            loc,
          };
  }
  if (result === null) throw new InternalCompilerError("union clone has no arms");
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: saved.id, init: source, loc }],
    result,
    type: sourceType,
    loc,
  };
}

/** A spread expression that is a conditional tree: a conditional, or a
 * `&&` whose right side continues one (`c && (d ? { a } : { b })`). Its
 * chosen leaf spreads; each arm is evaluated and copied in source order.
 * The static single-arm forms (conditionalSpreadOf, andSpreadOf,
 * conditionalRecordSpreadOf) handle the plain shapes; anything the field
 * desugar cannot express takes the dyn copy, which builds the nested arms
 * (lowerConditionalDynSource). */
function conditionalTreeSpread(expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isConditionalExpression(e)) return true;
  return (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
    conditionalTreeSpread(e.right)
  );
}

/** Test hook: the work the conditional-spread layout probes did since the last
 * call, in the units that make it grow: field inspections (one per field a
 * field set is built from, and one per field a spread copies), contributor
 * visits (one per property a lookahead reads, and one per spread descriptor a
 * lookahead probes), and property questions asked of the checker. */
interface SpreadLayoutWork {
  fieldInspections: number;
  contributorVisits: number;
  propertyQuestions: number;
}

let spreadLayoutWork: SpreadLayoutWork = emptySpreadLayoutWork();

function emptySpreadLayoutWork(): SpreadLayoutWork {
  return { fieldInspections: 0, contributorVisits: 0, propertyQuestions: 0 };
}

export function takeSpreadLayoutWork(): SpreadLayoutWork {
  const work = spreadLayoutWork;
  spreadLayoutWork = emptySpreadLayoutWork();
  return work;
}

/** The field sets one literal's layout probes read, keyed by the context they
 * describe. A context is a checker type under the generic bindings the literal
 * lowers under, together with the shape that type maps to there; one scope per
 * literal's lowering fixes the bindings, so a type another instantiation maps
 * differently cannot read this literal's set, and each entry checks the layout
 * it was read from before it answers (SpreadLayoutEntry). */
interface SpreadLayoutScope {
  readonly contexts: Map<ts.Type, SpreadLayoutEntry>;
}

/** One context's field set: the declared names, the fields the context cannot
 * omit, and the checker's answer for a name the shape does not carry. The
 * layout the set was read from comes with it. A mapped shape is not a layout
 * version of its own: its fields are REPLACED when a recursive placeholder
 * closes or an assertion extends it, and the same shape object then holds
 * another layout. The entry keeps the field list it read, so an unchanged list
 * answers in one comparison and a replaced one is checked against the names
 * and omission answers it was built from before it is reused. */
interface SpreadLayoutEntry {
  readonly shape: IrRecordShape;
  readonly shapeId: string;
  /** The field list the sets below were read from. */
  fields: readonly IrRecordField[];
  readonly layout: SpreadLayoutSnapshot;
  readonly names: ReadonlySet<string>;
  readonly required: ReadonlySet<string>;
  readonly members: readonly ts.Type[];
  readonly found: Map<string, boolean>;
}

/** The field layout an entry was built from, field by field: the names and
 * whether the slot can be left unset. */
interface SpreadLayoutSnapshot {
  readonly names: readonly string[];
  readonly omittable: readonly boolean[];
}

/** Whether the field slot can be left unset: exactly when omittedFieldValue
 * has a value for it (an undefined-armed union, a checked-dynamic slot), read
 * without building that value so a layout can be checked against its
 * snapshot. */
function fieldOmittable(lowerer: Lowerer, field: IrRecordField): boolean {
  if (field.type.kind === "dyn") return true;
  return field.type.kind === "union" && lowerer.armTag(field.type.unionId, UNDEFINED_T) >= 0;
}

/** Whether `shape` still holds the layout `snapshot` was taken from. */
function layoutMatches(
  lowerer: Lowerer,
  shape: IrRecordShape,
  snapshot: SpreadLayoutSnapshot,
): boolean {
  const fields = shape.fields;
  spreadLayoutWork.fieldInspections += fields.length;
  if (fields.length !== snapshot.names.length) return false;
  for (let at = 0; at < fields.length; at++) {
    const field = fields[at]!;
    if (field.name !== snapshot.names[at]) return false;
    if (fieldOmittable(lowerer, field) !== snapshot.omittable[at]) return false;
  }
  return true;
}

function contextFieldSet(
  lowerer: Lowerer,
  contextual: ts.Type,
  shapeId: string,
  shape: IrRecordShape,
  loc: SrcLoc,
  scope: SpreadLayoutScope | undefined,
): SpreadLayoutEntry {
  const cached = scope?.contexts.get(contextual);
  if (cached !== undefined && cached.shape === shape && cached.shapeId === shapeId) {
    // The same field list is the same layout: the registry replaces the list
    // when it changes one, and this is the whole check a probe pays for.
    if (cached.fields === shape.fields) return cached;
    if (layoutMatches(lowerer, shape, cached.layout)) {
      cached.fields = shape.fields;
      return cached;
    }
  }
  const names = new Set<string>();
  const required = new Set<string>();
  const snapshotNames: string[] = [];
  const omittable: boolean[] = [];
  for (const field of shape.fields) {
    spreadLayoutWork.fieldInspections++;
    names.add(field.name);
    snapshotNames.push(field.name);
    const canOmit = fieldOmittable(lowerer, field);
    omittable.push(canOmit);
    // A field the literal cannot fill in for: the same omission the field
    // desugar refuses (omittedFieldValue), read once per context.
    if (!canOmit) required.add(field.name);
  }
  const entry: SpreadLayoutEntry = {
    shape,
    shapeId,
    fields: shape.fields,
    layout: { names: snapshotNames, omittable },
    names,
    required,
    members: contextual.isUnionType() ? ts.constituentTypes(contextual) : [contextual],
    found: new Map(),
  };
  scope?.contexts.set(contextual, entry);
  return entry;
}

/** Whether the context carries `name` as a property of one of its members.
 * Asked once per context and name, not once per probe: the spread lookaheads
 * ask about the same carriers repeatedly. */
function contextCarries(lowerer: Lowerer, context: SpreadLayoutEntry, name: string): boolean {
  const known = context.found.get(name);
  if (known !== undefined) return known;
  const answer = context.members.some((m) => {
    spreadLayoutWork.propertyQuestions++;
    return lowerer.checker.getPropertyOfType(m, name) !== undefined;
  });
  context.found.set(name, answer);
  return answer;
}

/** Whether a fresh literal holds a property its checker context cannot (only
 * reachable through type assertions and satisfies: fresh-literal
 * excess-property checks reject the direct spelling). Such a literal builds
 * at its OWN type, so the context's required fields never reach it. The
 * probe is against the CHECKER's contextual type, not the mapped shape: a
 * property the contextual type carries but the shape dropped belongs to the
 * drop paths. Computed keys keep their existing paths. Shared with the
 * conditional-spread carrier probe, which must read the same layout decision
 * before concluding that the context requires a field of the carrier. */
function literalHasExtraProperty(
  lowerer: Lowerer,
  literal: ts.ObjectLiteralExpression,
  context: SpreadLayoutEntry,
): boolean {
  return literal.properties.nodes.some((p) => {
    if (ts.isSpreadAssignment(p) || !p.name) return false;
    const text = propertyKeyText(p.name);
    return text !== null && !context.names.has(text) && !contextCarries(lowerer, context, text);
  });
}

/** The value a record literal's field slot holds when the literal omits
 * `field`: the ABSENT state for an undefined-armed union, the absent marker
 * for an optional checked-dynamic slot, the dyn undefined for a required
 * checked-dynamic slot, and undefined where the slot's type holds it. Null
 * when the slot cannot be missing, which is the only case lowering refuses
 * (SC2002). Shared with the conditional-spread carrier probe so both read
 * omission the same way. */
function omittedFieldValue(lowerer: Lowerer, field: IrRecordField, loc: SrcLoc): IrExpr | null {
  return (
    lowerer.absentFieldValue(field, loc) ??
    (field.type.kind === "dyn" ? dynUndefinedExpr(loc) : null)
  );
}

/** The carrier properties the field desugar expresses, or null when the
 * literal holds a member kind it cannot (`{ [k]: v }`, a method, an accessor,
 * a nested spread). Null also for an empty carrier, which spreads nothing. */
function condSpreadProps(literal: ts.ObjectLiteralExpression): CondSpreadProp[] | null {
  if (literal.properties.nodes.length === 0) return null;
  const props: CondSpreadProp[] = [];
  for (const p of literal.properties.nodes) {
    if (
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      p.name &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    ) {
      props.push(p as CondSpreadProp);
    } else {
      return null;
    }
  }
  return props;
}

/** Whether the checker's contextual type for a carrier literal requires a
 * field the literal does not write. That context is the enclosing literal's
 * whole target record, which every contributor completes together: lowering
 * the carrier against it refuses with SC2002 (`{ tag, ...(items && { items
 * }) }` would need the carrier to supply `tag`). Everywhere the context's
 * required fields are the carrier's own, the record-or-unit copy keeps the
 * spread as it always has.
 *
 * `props` are the carrier's keys, already filtered to the member kinds the
 * desugar expresses (condSpreadProps): a member it cannot model keeps the
 * copy path, which is where every such spread lowers today. A field the
 * context requires is missing only when the carrier omits it AND the literal
 * lowering could not fill the slot either (omittedFieldValue), which is what
 * the context's `required` set holds. */
function carrierMissesContextField(
  lowerer: Lowerer,
  carrier: ts.ObjectLiteralExpression,
  props: readonly CondSpreadProp[],
  loc: SrcLoc,
  scope: SpreadLayoutScope | undefined,
): boolean {
  const contextualTs = lowerer.checker.getContextualType(carrier) ?? lowerer.typeOf(carrier);
  const contextual = lowerer.mapTypeOf(contextualTs);
  if (contextual?.kind !== "record") return false;
  const shape = lowerer.shapes.get(contextual.shapeId);
  if (!shape || shape.indexValue || shape.tuple) return false;
  const context = contextFieldSet(lowerer, contextualTs, contextual.shapeId, shape, loc, scope);
  // A carrier holding a key outside this context builds at its own type, so
  // the context's required fields never reach it (the same layout decision
  // literalHasExtraProperty makes for every literal).
  if (literalHasExtraProperty(lowerer, carrier, context)) return false;
  const written = new Set<string>();
  for (const prop of props) {
    const name = propNameText(lowerer, prop.name);
    if (name !== null) written.add(name);
  }
  // The carrier misses a field exactly when it writes fewer of the context's
  // required names than the context requires: read the carrier's own keys,
  // never the context's fields.
  let remaining = context.required.size;
  for (const name of written) if (context.required.has(name)) remaining--;
  return remaining > 0;
}

/** Whether a conditional tree carries a fresh object literal with properties
 * at any leaf. Such a leaf is contextually typed by the enclosing literal's
 * record and must build at its own shape (the conditional-tree lowering); a
 * tree of record-valued expressions (`c ? {} : d ? rowA : rowB`) is one
 * record source the field desugar copies as before. */
function conditionalTreeCarriesLiteral(expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isConditionalExpression(e))
    return conditionalTreeCarriesLiteral(e.whenTrue) || conditionalTreeCarriesLiteral(e.whenFalse);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return conditionalTreeCarriesLiteral(e.right);
  return ts.isObjectLiteralExpression(e) && e.properties.nodes.length > 0;
}

/** `...(c && { k: v })`: spreading a falsy primitive (false, 0, "", NaN)
 * copies nothing, so the idiom is `...(c ? { k: v } : {})` with `c`
 * evaluated once. Recognized only where the spread's own type mixes the
 * record with primitive arms; a record or record-or-unit spread keeps the
 * ordinary source-copy path. */
export function andSpreadOf(
  lowerer: Lowerer,
  expr: ts.Expression,
  /** The field sets the enclosing literal's probes read, when the caller
   * lowers inside one (SpreadLayoutScope). Probes outside a literal's
   * lowering read their context afresh. */
  layout?: SpreadLayoutScope,
): { cond: ts.Expression; props: CondSpreadProp[]; whenTrue: boolean } | "unsupported" | null {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
    return null;
  let right: ts.Expression = e.right;
  while (ts.isParenthesizedExpression(right)) right = right.expression;
  if (!ts.isObjectLiteralExpression(right)) return null;
  const spreadType = lowerer.mapTypeOf(lowerer.typeOf(e));
  // Every falsy value is a primitive, which spreads nothing, so `c && {
  // ... }` contributes the literal's members exactly when c is truthy,
  // whatever c's type. The checker's union of the two decides the
  // representation where it maps; where it does not (a member typed by a
  // checked-dynamic value such as an AbortSignal), the syntax decides.
  if (spreadType === null || spreadType.kind === "dyn") {
    return syntacticAndSpread(right, e.left);
  }
  // The checker types the pair as the CONDITION alone when that condition has
  // only falsy values by its type, so a mapped non-union primitive here is the
  // guard and not the members. A literal-only condition type can be a flow
  // narrowing of a binding a closure assigns: `let cancelled = false` with a
  // nested `set()` reads as `false` at the spread, which types
  // `cancelled && { cancelled: true }` as the flag alone and left the pair
  // with no representation (SC1042). The value is the flag's at run time, so
  // the spread keeps the JS reading of its syntax: the members arrive exactly
  // when the flag is truthy, and a falsy flag neither adds a key nor evaluates
  // them. Every falsy value is a primitive with no own keys, which is why the
  // desugar is the same one the checked-dynamic condition takes above.
  if (narrowedFalsyAndSpread(lowerer, expr)) return syntacticAndSpread(right, e.left);
  if (spreadType?.kind !== "union") return null;
  const arms = lowerer.unions.get(spreadType.unionId)?.arms ?? [];
  // The falsy primitive the condition itself contributes (`c && { k: v }`
  // with `c: string | undefined` types as `"" | { k } | undefined`).
  const primitiveFalsyArm = arms.some(
    (arm) => arm.kind === "bool" || arm.kind === "f64" || arm.kind === "string",
  );
  // The checker DROPS a falsy arm the `&&` can never yield (`ttl: "1h" |
  // undefined` types `ttl && { ttl }` as that record | undefined), leaving
  // record | unit with no primitive arm. Accept that shape where the
  // condition's falsy path yields exactly the unit arm the spread type
  // already carries: a condition arm that is neither a reference the falsy
  // path can trap nor an arm the result can absorb made that `&&` the
  // union-conversion refusal, so no program that lowered before reaches this
  // branch, and a reference arm is always truthy, so the falsy path is that
  // unit (falsyIsOnlyUnit).
  const conditionArms = (() => {
    const condition = lowerer.mapTypeOf(lowerer.typeOf(e.left));
    return condition?.kind === "union" ? (lowerer.unions.get(condition.unionId)?.arms ?? []) : [];
  })();
  const strandedConditionArm = conditionArms.some(
    (arm) =>
      !isUnitType(arm) &&
      !REF_TRUTHY_KINDS.has(arm.kind) &&
      lowerer.armTag(spreadType.unionId, arm) < 0,
  );
  // `items && { items }` with `items: number[] | undefined` types as that
  // record | undefined: every non-unit arm of the condition is a REFERENCE,
  // which is always truthy, so the `&&` yields the record or else the unit the
  // spread type already carries, exactly the desugar's `cond ? value :
  // absent`. Take it only where the record-or-unit COPY has no layout for the
  // carrier (`carrierMissesContextField`): the copy keeps every spread that
  // lowers there today, including one whose carrier overrides a required field
  // or holds an accessor record, while this shape's carrier cannot be built
  // against the enclosing literal's whole target record at all (SC2002).
  const falsyIsOnlyUnit =
    conditionArms.length > 0 &&
    conditionArms.every((arm) => isUnitType(arm) || REF_TRUTHY_KINDS.has(arm.kind));
  const carrierProps = falsyIsOnlyUnit ? condSpreadProps(right) : null;
  const copyCannotLowerCarrier =
    carrierProps !== null &&
    carrierMissesContextField(lowerer, right, carrierProps, locOf(right), layout);
  if (
    arms.filter((arm) => arm.kind === "record").length !== 1 ||
    !arms.every(
      (arm) =>
        arm.kind === "record" ||
        arm.kind === "bool" ||
        arm.kind === "f64" ||
        arm.kind === "string" ||
        isUnitType(arm),
    ) ||
    (!primitiveFalsyArm && !strandedConditionArm && !copyCannotLowerCarrier)
  )
    return null;
  const props = condSpreadProps(right);
  if (props === null) return "unsupported";
  return { cond: e.left, props, whenTrue: true };
}

function syntacticAndSpread(
  right: ts.ObjectLiteralExpression,
  cond: ts.Expression,
): { cond: ts.Expression; props: CondSpreadProp[]; whenTrue: boolean } | "unsupported" {
  const props = condSpreadProps(right);
  if (props === null) return "unsupported";
  return { cond, props, whenTrue: true };
}

/** An `&&` spread the checker typed from a guard that has only falsy values
 * by its type, where that type is a flow narrowing rather than a literal the
 * source fixes: `let cancelled = false` that a nested function assigns reads
 * as `false` here, so `cancelled && { cancelled: true }` maps to the flag
 * alone and the members never enter the enclosing literal's shape. The
 * members are the run time flag's to select, so the literal cannot keep a
 * fixed record shape. */
function narrowedFalsyAndSpread(lowerer: Lowerer, expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
    return false;
  let right = e.right;
  while (ts.isParenthesizedExpression(right)) right = right.expression;
  if (!ts.isObjectLiteralExpression(right)) return false;
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(e));
  if (
    mapped === null ||
    (mapped.kind !== "bool" && mapped.kind !== "f64" && mapped.kind !== "string")
  )
    return false;
  return flowTypeOnlyNarrows(lowerer, e.left);
}

/** `...(c ? source : {})` (either arm order; the empty arm may also be
 * `undefined` or `null`) where `source` maps to a record and is not the
 * literal the field desugar handles (conditionalSpreadOf). The spread
 * copies the source's fields when the source arm is taken and nothing
 * otherwise, which is the copy of a `Record | undefined` spread source. */
export function conditionalRecordSpreadOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): { cond: ts.Expression; source: ts.Expression; whenTrue: boolean } | null {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isConditionalExpression(e)) return null;
  const isEmpty = (x: ts.Expression): boolean =>
    (ts.isObjectLiteralExpression(x) && x.properties.nodes.length === 0) ||
    x.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(x) &&
      x.text === "undefined" &&
      (lowerer.typeOf(x).flags & ts.TypeFlags.Undefined) !== 0);
  const whenTrue = withoutParentheses(e.whenTrue);
  const whenFalse = withoutParentheses(e.whenFalse);
  const sourceIsTrue = isEmpty(whenFalse) && !isEmpty(whenTrue);
  if (!sourceIsTrue && !(isEmpty(whenTrue) && !isEmpty(whenFalse))) return null;
  const source = sourceIsTrue ? whenTrue : whenFalse;
  // A nested conditional arm whose leaves are fresh object literals is not
  // one record source: each literal leaf is contextually typed by the
  // enclosing literal's record and must build at its own shape. The whole
  // literal takes the general conditional-spread lowering instead
  // (lowerConditionalDynSource builds the nested arms in order, merged with
  // the surrounding fields). A nested conditional of record-valued
  // expressions (`c ? {} : d ? rowA : rowB`) stays a record source.
  if (
    ts.isConditionalExpression(source) &&
    (conditionalTreeCarriesLiteral(source.whenTrue) ||
      conditionalTreeCarriesLiteral(source.whenFalse))
  )
    return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(source))?.kind !== "record") return null;
  return { cond: e.condition, source, whenTrue: sourceIsTrue };
}

/** A conditional spread (conditionalSpreadOf / andSpreadOf) whose carrier
 * literal holds a key the closed target shape declares no slot for, as the
 * `c ? literal : undefined` source lowerConditionalRecordSpread builds. Null
 * when every carried key has a slot (the per-field desugar handles those)
 * unless `inWidthLiteral` (another conditional spread of the same literal
 * keeps undeclared keys, so this one must contribute to the kept source in
 * order too), when the target is an index-signature or tuple shape, or when
 * the target cannot hold a kept source (recordMayKeepSource). */
function conditionalWidthSpread(
  lowerer: Lowerer,
  cs: { cond: ts.Expression; props: CondSpreadProp[]; whenTrue: boolean },
  shape: IrRecordShape,
  type: IrType,
  inWidthLiteral = false,
): { cond: ts.Expression; source: ts.Expression; whenTrue: boolean } | null {
  if (shape.indexValue || shape.tuple || type.kind !== "record") return null;
  if (
    !inWidthLiteral &&
    cs.props.every((p) => shape.fields.some((f) => f.name === propNameText(lowerer, p.name)))
  )
    return null;
  if (!recordMayKeepSource(lowerer, type)) return null;
  const carrier = cs.props[0]?.parent;
  if (carrier === undefined || !ts.isObjectLiteralExpression(carrier)) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(carrier))?.kind !== "record") return null;
  return { cond: cs.cond, source: carrier, whenTrue: cs.whenTrue };
}

/** The spread source of a conditionalRecordSpreadOf match: `c ? source :
 * undefined` as a `Record | undefined` value (cond first, the source only
 * when its arm is taken). */
function lowerConditionalRecordSpread(
  lowerer: Lowerer,
  spread: { cond: ts.Expression; source: ts.Expression; whenTrue: boolean },
  loc: SrcLoc,
): IrExpr {
  const cond = lowerer.lowerCondition(spread.cond);
  // A carrier literal (conditionalWidthSpread) builds at its own type: the
  // checker's contextual type for it is the enclosing literal's target,
  // whose other members the carrier does not hold.
  const own = ts.isObjectLiteralExpression(spread.source)
    ? lowerer.mapTypeOf(lowerer.typeOf(spread.source))
    : null;
  const source =
    own?.kind === "record" && ts.isObjectLiteralExpression(spread.source)
      ? lowerObjectLiteral(lowerer, spread.source, own, true)
      : lowerer.lowerExpr(spread.source);
  if (source.type.kind !== "record") lowerer.badType(spread.source, lowerer.typeOf(spread.source));
  const type = lowerer.withUndefinedArm(source.type);
  const present = lowerer.coerceToExpected(source, type);
  const absent = lowerer.wrappedUndefined(type, loc)!;
  return {
    kind: "ternary",
    cond,
    then: spread.whenTrue ? present : absent,
    else_: spread.whenTrue ? absent : present,
    type,
    loc,
  };
}

/** A spread's source expression with parentheses stripped, seeing through
 * an empty-object default: `...(x ?? {})` and `...(x || {})` spread exactly
 * what `...x` spreads (a nullish or other falsy value is a primitive with
 * no own keys, and x evaluates once either way). Only where `x` is a plain
 * record or a record-or-unit union, which the field copy and the
 * optional-spread desugar handle; index-signature and other sources keep
 * their paths. */
function spreadSourceNode(lowerer: Lowerer, expr: ts.Expression): ts.Expression {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    !ts.isBinaryExpression(e) ||
    (e.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken &&
      e.operatorToken.kind !== ts.SyntaxKind.BarBarToken)
  )
    return e;
  let right: ts.Expression = e.right;
  while (ts.isParenthesizedExpression(right)) right = right.expression;
  if (!ts.isObjectLiteralExpression(right) || right.properties.nodes.length !== 0) return e;
  let left: ts.Expression = e.left;
  while (ts.isParenthesizedExpression(left)) left = left.expression;
  const plainRecord = (t: IrType | undefined): boolean =>
    t?.kind === "record" && lowerer.shapes.get(t.shapeId)?.indexValue === undefined;
  const source = lowerer.mapTypeOf(lowerer.typeOf(left));
  if (plainRecord(source ?? undefined)) return left;
  if (source?.kind === "union") {
    const arms = lowerer.unions.get(source.unionId)?.arms ?? [];
    const records = arms.filter((arm) => arm.kind === "record");
    if (
      records.length === 1 &&
      plainRecord(records[0]) &&
      arms.every((arm) => arm.kind === "record" || isUnitType(arm))
    )
      return left;
  }
  return e;
}

/** A spread source the record desugar cannot enumerate: an untyped
 * (`unknown`) value, one whose shape carries an index signature
 * (`Record<string, unknown>`, `{ [key: string]: T }`) so its keys are
 * runtime state, or a class instance, whose own enumerable properties only
 * its dyn view knows. Node copies own enumerable keys in insertion order,
 * which the checked-dynamic object reproduces. */
function dynSpreadSource(lowerer: Lowerer, node: ts.Expression): boolean {
  const e = spreadSourceNode(lowerer, node);
  if ((lowerer.typeOf(e).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  const indexed = (t: IrType | null): boolean => {
    if (t?.kind === "record") return lowerer.shapes.get(t.shapeId)?.indexValue !== undefined;
    if (t?.kind === "union")
      return (lowerer.unions.get(t.unionId)?.arms ?? []).some((arm) => indexed(arm));
    return false;
  };
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(e));
  return mapped?.kind === "dyn" || indexed(mapped) || mapped?.kind === "object";
}

/** The ClassInfos of `className`'s class and its bases, most derived first,
 * up to the runtime error layout. Empty for a runtime-provided class. The
 * name is the IR one, so an instantiated generic class (`Box%0`) resolves to
 * its own ClassInfo instead of the fieldless family metadata. */
function classChainOf(lowerer: Lowerer, className: string): ClassInfo[] {
  const chain: ClassInfo[] = [];
  for (
    let info = lowerer.classes.get(className);
    info && !chain.includes(info);
    info = info.base ?? undefined
  ) {
    if (RUNTIME_ERROR_CLASSES.has(info.def.name)) break;
    chain.push(info);
  }
  return chain;
}

/** Whether the dyn view of instances of `type` can represent every field it
 * exposes (classDynViewSupported). A runtime-provided class has no ClassInfo
 * here; its view is the runtime's own. */
function classViewAvailable(lowerer: Lowerer, type: IrType & { kind: "object" }): boolean {
  const chain = classChainOf(lowerer, type.className);
  const info = chain[0];
  if (!info) return true;
  // An error view keeps a declared `message` non-enumerable (unlike `name`,
  // its write does not mark it) and holds `stack` as an accessor, which the
  // field cannot be written into.
  if (
    lowerer.isSubclassOf(type.className, "%Error") &&
    chain.some((link) =>
      link.fieldOrder.some((field) => field.name === "message" || field.name === "stack"),
    )
  )
    return false;
  return classDynViewSupported(
    [...info.fields].map(([name, fieldType]) => ({ name, type: fieldType })),
    (id) => lowerer.shapes.get(id),
    (id) => lowerer.unions.get(id),
  );
}

/** The own enumerable fields an instance of `type` definitely has, which a
 * spread of it copies: public data fields the class and its bases declare and
 * initialize. An accessor, a `#private` field or compiler-owned (`%`) storage
 * is not an own property; `declare` fields are erased; a field a method
 * creates lazily may be absent. A runtime error class contributes none:
 * Error's name, message, stack and cause are not enumerable own properties. */
function classOwnEnumerableFieldNames(
  lowerer: Lowerer,
  type: IrType & { kind: "object" },
): Set<string> {
  const names = new Set<string>();
  for (const info of classChainOf(lowerer, type.className)) {
    for (const field of info.fieldOrder) {
      if (field.deferredCreation || field.errorCause) continue;
      if (!isClassOwnEnumerableFieldName(field.name)) continue;
      if (info.erasedFields?.has(field.name)) continue;
      names.add(field.name);
    }
  }
  return names;
}

/** The class fields the checked-dynamic copy of `expr` relies on to write
 * every declared field of `type` that has no absent state, or null when one
 * of them is not guaranteed. The copy enumerates own keys at run time, so a
 * required field is guaranteed only when the literal itself writes it, a
 * class spread copies it as an own enumerable field, or a record spread
 * carries it as a non-absent field. Without that guarantee the conversion
 * would throw where Node's spread leaves the property absent.
 *
 * A class field is returned only when no other contributor supplies that
 * field, with every class whose spread copies it here: one class that keeps
 * the field enumerable is enough to keep it present. Each monomorphized copy
 * of a literal answers for its own classes. */
function dynSpreadClassGuarantees(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  type: IrType & { kind: "record" },
): SpreadFieldGuarantee[] | null {
  const shape = lowerer.shapes.get(type.shapeId);
  if (!shape) return null;
  const literalLoc = locOf(expr);
  const names = new Set<string>();
  const otherNames = new Set<string>();
  const classFields = new Map<string, SpreadFieldGuarantee>();
  for (const prop of expr.properties.nodes) {
    if (ts.isSpreadAssignment(prop)) {
      const source = spreadSourceNode(lowerer, prop.expression);
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(source));
      if (mapped?.kind === "object") {
        // A class whose view cannot represent one of its fields throws when
        // the copy materializes it; keep the refusal instead.
        if (!classViewAvailable(lowerer, mapped)) return null;
        for (const field of classOwnEnumerableFieldNames(lowerer, mapped)) {
          names.add(field);
          const known = classFields.get(field);
          if (known) known.classNames.push(mapped.className);
          else classFields.set(field, { classNames: [mapped.className], field, loc: locOf(prop) });
        }
      } else if (mapped?.kind === "record") {
        for (const field of lowerer.shapes.get(mapped.shapeId)?.fields ?? [])
          if (
            !(field.type.kind === "union" && lowerer.armTag(field.type.unionId, UNDEFINED_T) >= 0)
          ) {
            names.add(field.name);
            otherNames.add(field.name);
          }
      }
      continue;
    }
    const name = prop.name;
    if (
      name &&
      (ts.isIdentifier(name) ||
        ts.isStringLiteral(name) ||
        ts.isNumericLiteral(name) ||
        (ts.isComputedPropertyName(name) && literalComputedKey(lowerer, name) !== null))
    ) {
      // `__proto__: value` sets the prototype; it defines no own key.
      if (
        ts.isPropertyAssignment(prop) &&
        !ts.isComputedPropertyName(name) &&
        name.text === "__proto__"
      )
        continue;
      names.add(propNameText(lowerer, name));
      otherNames.add(propNameText(lowerer, name));
    }
  }
  const required = shape.fields.filter(
    (field) => lowerer.absentFieldValue(field, literalLoc) === null && field.type.kind !== "dyn",
  );
  if (!required.every((field) => names.has(field.name))) return null;
  return [...classFields.values()].filter(
    (guarantee) =>
      required.some((f) => f.name === guarantee.field) && !otherNames.has(guarantee.field),
  );
}

/** The syntax fence for a conditional spread no lowering expresses. Fired
 * once the checked-dynamic fallback and the distributed lowering decline. */
const CONDITIONAL_SPREAD_FENCE =
  "conditional spreads beyond `...(c ? { field: v } : {})`, `...(c ? record : {})` and one `...(c ? { a } : { b })` after properties without effects (spell other shapes as optional fields)";

/** `expr` as a checked-dynamic object validated into `type` — the
 * copy-then-check a spread of an untyped or runtime-keyed source needs
 * (`{ ...item }` out of a `Record<string, unknown>`). Null when no spread
 * source is of that world or the target shape has no checked extraction:
 * the caller keeps its own refusal. Keys the target does not declare drop
 * (divergence 36/68's spread stance). */
function dynSpreadLiteral(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  type: IrType,
  conditional = false,
): IrExpr | null {
  if (type.kind !== "record") return null;
  // A conditional spread's keys are runtime state too — which arm runs (and
  // whether it contributes any key at all) is decided at runtime, and one
  // contributor per name cannot express a later conditional addressing a
  // name an earlier contributor already wrote.
  const qualifies = (node: ts.Expression): boolean =>
    dynSpreadSource(lowerer, node) ||
    (conditional &&
      (conditionalSpreadOf(node) !== null ||
        andSpreadOf(lowerer, node) !== null ||
        conditionalTreeSpread(node)));
  if (
    !expr.properties.nodes.some((prop) => ts.isSpreadAssignment(prop) && qualifies(prop.expression))
  )
    return null;
  // A class spread copies only own enumerable keys at run time, while the
  // checked conversion reads every declared field. Keep the refusal when a
  // required field is not guaranteed to be written: Node's spread leaves it
  // absent, and a required record slot cannot answer undefined.
  const classSpread = expr.properties.nodes.some(
    (prop) =>
      ts.isSpreadAssignment(prop) &&
      lowerer.mapTypeOf(lowerer.typeOf(spreadSourceNode(lowerer, prop.expression)))?.kind ===
        "object",
  );
  let guarantees: SpreadFieldGuarantee[] = [];
  if (classSpread) {
    const covered = dynSpreadClassGuarantees(lowerer, expr, type);
    if (covered === null) return null;
    guarantees = covered;
  }
  if (
    !canDynCheckTo(
      type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    return null;
  // A field counted on here can still be made non-enumerable by an
  // Object.defineProperty lowered later; checkSpreadFieldGuarantees refuses
  // the build when the final class layout gives it an attribute slot.
  for (const guarantee of guarantees) {
    const { loc, field, classNames } = guarantee;
    lowerer.spreadFieldGuarantees.set(
      `${loc.file}:${loc.start}:${field}:${classNames.join(",")}`,
      guarantee,
    );
  }
  // The target is a declared record, so a conditional source's arm has the
  // record as its checker context: lower the arms as the dyn values whose
  // own keys the copy reads, not against the record one arm need not
  // complete.
  return lowerer.coerceToExpected(lowerDynObjectLiteral(lowerer, expr, undefined, true), type);
}

/** The PURE index-signature record `candidate` names — every key an overflow
 * entry, no declared field, no tuple — when a checked-dynamic value converts
 * into it. Null for any other type. */
function indexSignatureDestination(
  lowerer: Lowerer,
  candidate: IrType | undefined,
): (IrType & { kind: "record" }) | null {
  if (candidate?.kind !== "record") return null;
  const shape = lowerer.shapes.get(candidate.shapeId);
  if (!shape || shape.tuple || shape.fields.length > 0 || !shape.indexValue) return null;
  return canDynCheckTo(
    candidate,
    (id) => lowerer.shapes.get(id),
    (id) => lowerer.unions.get(id),
  )
    ? candidate
    : null;
}

/** Whether the literal's checker CONTEXT is a checked-dynamic value (an
 * `unknown`/`any` slot, or a record whose values are): that context is the
 * value's home, so no record layout stands between the literal and its
 * destination, and each runtime key stays where the source writes it. */
function checkedDynamicDestination(lowerer: Lowerer, expr: ts.ObjectLiteralExpression): boolean {
  const contextual = lowerer.checker.getContextualType(expr);
  return contextual !== undefined && lowerer.mapTypeOf(contextual)?.kind === "dyn";
}

/** `expr` — a literal whose property name is decided at runtime — as the
 * checked-dynamic object the literal's own keys describe. No record shape can
 * hold a runtime-decided name: a record stores declared fields sorted and
 * overflow entries apart, while Node writes the key where it stands
 * (`{ [k]: 2, n: 1 }` enumerates `k` first), and TypeScript itself drops a
 * union-keyed computed property from the literal's inferred type once a
 * spread joins the literal while the evaluated object keeps the key. The
 * destination's conversion checks the values afterwards (the same
 * copy-then-check `dynSpreadLiteral` applies to a runtime-keyed source).
 * A pure index-signature destination is the value's real home, so coerce
 * into it directly; a destination with declared fields is left to the
 * caller's own conversion. */
function runtimeKeyedDynLiteral(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  prop: ts.ObjectLiteralElementLike,
  type: IrType,
  expected?: IrType,
): IrExpr {
  const destination =
    indexSignatureDestination(lowerer, expected) ?? indexSignatureDestination(lowerer, type);
  if (destination === null && !checkedDynamicDestination(lowerer, expr)) {
    // A layout that keeps DECLARED fields beside an index signature
    // (`{ fixed: 1, [key]: 2 }`, inferred as `{ fixed: number; [x: string]:
    // number }`) stores the declared fields ahead of the overflow a runtime
    // key lands in, so the value would print them first instead of where
    // Node writes them. Nothing in that layout can carry the order, so the
    // form keeps its refusal.
    const mixedLayout = [expected, type].some((candidate) => {
      if (candidate?.kind !== "record") return false;
      const shape = lowerer.shapes.get(candidate.shapeId);
      return shape !== undefined && !shape.tuple && shape.fields.length > 0 && !!shape.indexValue;
    });
    if (mixedLayout) {
      lowerer.unsupported(
        "SC1090",
        prop.name ?? prop,
        "computed property keys (compile-time-known keys fold — a pure expression whose checker type is one string or number literal: consts, enum members, quoted keys, templates of those — `{ [MARKER]: v }`; runtime string keys write through an index-signature target; symbol keys stay out)",
      );
    }
  }
  const dyn = lowerDynObjectLiteral(lowerer, expr, undefined, true);
  return destination === null ? dyn : lowerer.coerceToExpected(dyn, destination);
}

/** A conditional spread source in a checked-dynamic literal, as the dyn
 * value whose own keys the copy reads. The whole ternary lowers arm by arm
 * (`c && {...}` is `c ? {...} : undefined` — a primitive contributes no
 * keys, JS's own spread rule) because an arm's checker CONTEXT is the
 * enclosing literal's record, which one arm need not complete: a fresh arm
 * literal builds for its own type and converts. */
function lowerConditionalDynSource(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const toDyn = (armNode: ts.Expression): IrExpr => {
    let e = armNode;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isConditionalExpression(e)) return lowerConditionalDynSource(lowerer, e);
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      // `c && arm`: a falsy left is a primitive with no own keys, so its
      // spread copies nothing — the empty arm. `arm` may be a fresh literal,
      // a nested conditional or any other record-valued expression.
      const loc = locOf(e);
      return {
        kind: "ternary",
        cond: lowerer.lowerCondition(e.left),
        then: toDyn(e.right),
        else_: dynUndefinedExpr(loc),
        type: DYN,
        loc,
      };
    }
    // A fresh arm literal builds as the dyn object its keys describe. Asking
    // the record lowering for it would read the arm's checker CONTEXT — the
    // enclosing literal's record, which this one arm need not complete — and
    // fail the arm for fields the other contributor supplies.
    if (ts.isObjectLiteralExpression(e)) return lowerDynObjectLiteral(lowerer, e);
    return lowerer.lowerExprExpecting(e, DYN);
  };
  let e = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isConditionalExpression(e)) {
    const loc = locOf(e);
    return {
      kind: "ternary",
      cond: lowerer.lowerCondition(e.condition),
      then: toDyn(e.whenTrue),
      else_: toDyn(e.whenFalse),
      type: DYN,
      loc,
    };
  }
  return toDyn(e);
}

/** A conditional spread's carrier property: `name: value` or shorthand,
 * with an identifier/string-literal name. */
export type CondSpreadProp = (ts.PropertyAssignment | ts.ShorthandPropertyAssignment) & {
  name: ts.Identifier | ts.StringLiteral;
};

export function conditionalSpreadOf(
  expr: ts.Expression,
): { cond: ts.Expression; props: CondSpreadProp[]; whenTrue: boolean } | "unsupported" | null {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isConditionalExpression(e)) return null;
  const whenTrue = withoutParentheses(e.whenTrue);
  const whenFalse = withoutParentheses(e.whenFalse);
  if (!ts.isObjectLiteralExpression(whenTrue) || !ts.isObjectLiteralExpression(whenFalse)) {
    return "unsupported";
  }
  const trueCarries =
    whenFalse.properties.nodes.length === 0 && whenTrue.properties.nodes.length > 0;
  const falseCarries =
    whenTrue.properties.nodes.length === 0 && whenFalse.properties.nodes.length > 0;
  if (!trueCarries && !falseCarries) return "unsupported"; // both empty is tsc-unreachable; both non-empty has no single desugar
  const carrier = trueCarries ? whenTrue : whenFalse;
  const props: CondSpreadProp[] = [];
  for (const p of carrier.properties.nodes) {
    if (
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      p.name &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    ) {
      props.push(p as CondSpreadProp);
    } else {
      return "unsupported";
    }
  }
  return { cond: e.condition, props, whenTrue: trueCarries };
}

/** The record arms of a union spread source of the declared-shape merge,
 * or null unless every arm is a non-tuple record or the null/undefined
 * unit and at least one arm is a record. Unit arms contribute nothing:
 * CopyDataProperties skips nullish sources. */
function declaredMergeUnionArms(
  lowerer: Lowerer,
  unionId: string,
): { tag: number; shapeId: string; shape: IrRecordShape }[] | null {
  const def = lowerer.unions.get(unionId);
  if (!def) return null;
  const arms: { tag: number; shapeId: string; shape: IrRecordShape }[] = [];
  for (let tag = 0; tag < def.arms.length; tag++) {
    const arm = def.arms[tag]!;
    if (arm.kind === "undefinedT" || arm.kind === "nullT") continue;
    if (arm.kind !== "record") return null;
    const armShape = lowerer.shapes.get(arm.shapeId);
    if (!armShape || armShape.tuple) return null;
    arms.push({ tag, shapeId: arm.shapeId, shape: armShape });
  }
  return arms.length > 0 ? arms : null;
}

/** `{ ...idx, ...idx2 }` typed a DECLARED shape (no index signature) — the
 * defaults-merge idiom over runtime-keyed sources (`{ ...fromEntries(a),
 * ...fromEntries(b) }` typed AppConfig). Lowers to ONE interned helper
 * call: sources evaluate once each as arguments (source order — computed
 * sources included, JS's evaluate-once), the result starts all-undefined
 * (every target field must be optional — the runtime keys decide
 * presence), and each source's keys apply in JS own-key order with a
 * per-key dispatch onto the declared fields: a matching key writes the
 * field — identity when the source's value slot IS the field type, a
 * validated extraction otherwise (a dyn slot dynChecks; a union slot
 * re-tags arm-by-arm, and a value outside the field's arms throws the
 * catchable TypeError — divergence 34's keyed-write stance, where Node's
 * untyped copy would store the lie) — and a key naming NO declared field
 * is DROPPED (the shape cannot represent it; Node keeps it invisibly —
 * divergence 68). Later contributors overwrite earlier ones
 * (last-write-wins). Fixed, hybrid, and pure index records may contribute,
 * and so may a union of those records with the null/undefined unit: each
 * record arm copies through its own shape's helper behind its tag test,
 * a unit arm copies nothing (CopyDataProperties skips nullish sources),
 * and the union is held in a hidden local, so it still evaluates once, in
 * order. */
function lowerDeclaredSpreadMerge(
  lowerer: Lowerer,
  expr: ts.ObjectLiteralExpression,
  type: IrType & { kind: "record" },
  shape: IrRecordShape,
  loc: SrcLoc,
): IrExpr {
  interface Src {
    value: IrExpr;
    shapeId: string;
    shape?: IrRecordShape;
    /** A union source (`{ ...model.compat }` of `R | undefined`): each
     * record arm copies through its own shape's helper behind its tag
     * test, and a null or undefined arm copies nothing (CopyDataProperties
     * skips nullish sources). */
    arms?: { tag: number; shapeId: string; shape: IrRecordShape }[];
  }
  const srcs: Src[] = [];
  for (const prop of expr.properties.nodes) {
    const spread = prop as ts.SpreadAssignment; // caller-checked: all spreads
    const value = lowerer.lowerExpr(spread.expression);
    if (value.type.kind === "dyn") {
      srcs.push({ value, shapeId: "dyn" });
      continue;
    }
    if (value.type.kind === "union") {
      const arms = declaredMergeUnionArms(lowerer, value.type.unionId);
      if (arms) {
        for (const arm of arms) fenceAccessorSpreadSource(lowerer, prop, arm.shape);
        srcs.push({ value, shapeId: "union", arms });
        continue;
      }
    }
    const srcShape =
      value.type.kind === "record" ? lowerer.shapes.get(value.type.shapeId) : undefined;
    if (value.type.kind !== "record" || !srcShape || srcShape.tuple) {
      lowerer.unsupported(
        "SC1090",
        prop,
        `object spread of '${lowerer.fmt(value.type)}' into '${lowerer.fmt(type)}' (only records spread into a declared shape)`,
      );
    }
    fenceAccessorSpreadSource(lowerer, prop, srcShape);
    srcs.push({ value, shapeId: value.type.shapeId, shape: srcShape });
  }
  // Every target field must be optional: keys no source supplies stay
  // absent.
  for (const f of shape.fields) {
    if (f.type.kind !== "union" || lowerer.armTag(f.type.unionId, UNDEFINED_T) < 0) {
      const fallback = dynSpreadLiteral(lowerer, expr, type);
      if (fallback) return fallback;
      lowerer.unsupported(
        "SC1090",
        expr,
        `object spread of runtime-keyed sources onto the required field '${f.name}' (the keys decide presence at runtime — declare the field optional or spell it explicitly)`,
      );
    }
  }
  // Per (source value slot → field) conversion, checked up front so the
  // fence fires at the literal, not inside the interned helper.
  const conv = (
    iv: IrType,
    f: { name: string; type: IrType },
    v: IrExpr,
  ): { value: IrExpr } | { stmts: (write: (value: IrExpr) => IrStmt) => IrStmt[] } => {
    if (typeEquals(iv, f.type)) return { value: v };
    if (iv.kind === "dyn") {
      return { value: { kind: "dynCheck", value: v, type: f.type, loc } };
    }
    if (iv.kind === "union" && f.type.kind === "union") {
      const fUnion = f.type;
      const def = lowerer.unions.get(iv.unionId);
      const fDef = lowerer.unions.get(fUnion.unionId);
      if (def && fDef && def.arms.some((a) => lowerer.armTag(fUnion.unionId, a) >= 0)) {
        // Arm-by-arm validated re-tag, inline in the helper: matching
        // arms map by identity (unit arms re-wrap, value arms narrow and
        // wrap); anything else throws the catchable TypeError.
        return {
          stmts: (write) => {
            const chain = (i: number): IrStmt[] => {
              if (i >= def.arms.length) {
                return [
                  {
                    kind: "throw",
                    value: {
                      kind: "libCall",
                      fn: "error.new",
                      args: [
                        {
                          kind: "strLit",
                          value: `expected ${lowerer.fmt(fUnion)} at $.${f.name}`,
                          type: STRING,
                          loc,
                        },
                      ],
                      type: { kind: "object", className: "%TypeError" },
                      loc,
                    },
                    loc,
                  },
                ];
              }
              const arm = def.arms[i]!;
              const toTag = lowerer.armTag(fUnion.unionId, arm);
              if (toTag < 0) return chain(i + 1);
              const extracted: IrExpr = isUnitType(arm)
                ? {
                    kind: "unionWrap",
                    unionId: fUnion.unionId,
                    tag: toTag,
                    value: {
                      kind: "unitLit",
                      unit: arm.kind === "undefinedT" ? "undefined" : "null",
                      type: arm,
                      loc,
                    },
                    type: fUnion,
                    loc,
                  }
                : {
                    kind: "unionWrap",
                    unionId: fUnion.unionId,
                    tag: toTag,
                    value: {
                      kind: "unionNarrow",
                      unionId: iv.unionId,
                      tag: i,
                      value: v,
                      type: arm,
                      loc,
                    },
                    type: fUnion,
                    loc,
                  };
              return [
                {
                  kind: "if",
                  cond: {
                    kind: "unionIsTag",
                    unionId: iv.unionId,
                    tag: i,
                    negated: false,
                    value: v,
                    type: BOOL,
                    loc,
                  },
                  then: [write(extracted)],
                  else_: chain(i + 1),
                  loc,
                },
              ];
            };
            return chain(0);
          },
        };
      }
    }
    lowerer.unsupported(
      "SC1090",
      expr,
      `object spread into '${lowerer.fmt(type)}' where the source's '${lowerer.fmt(iv)}' values cannot reach the '${lowerer.fmt(f.type)}' field '${f.name}' (the value slot must be the field type, 'unknown', or a union covering the field's arms)`,
    );
  };
  // Apply each source before evaluating the next expression. Passing all
  // sources as one helper's arguments would read an earlier record after a
  // later source factory mutated it, contrary to object spread evaluation.
  const out = lowerer.declareHiddenLocal("%declMerge", type);
  const outRef = varRef(out.id, type, loc);
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: out.id,
      init: {
        kind: "recordLit",
        fields: shape.fields.map((f) => ({
          name: f.name,
          value: lowerer.absentFieldValue(f, loc)!,
        })),
        type,
        loc,
      },
      loc,
    },
  ];
  const mergeHelper = (source: Src, sourceType: IrType): string => {
    const key = `declmerge-source:${type.shapeId}:${source.shapeId}`;
    let helper = lowerer.valueHelpers.get(key);
    if (!helper) {
      helper = keyedHelperName(lowerer, "%rec.declmerge", key);
      const destination = varRef("out.0", type, loc);
      const receiver = varRef("source.0", sourceType, loc);
      const locals: IrLocal[] = [
        { id: "out.0", name: "out", type, mutable: false },
        { id: "source.0", name: "source", type: sourceType, mutable: false },
      ];
      const body: IrStmt[] = [];
      if (!source.shape) {
        // CopyDataProperties skips nullish sources, even when an erased
        // record view supplies the checker's apparent object type.
        body.push({
          kind: "if",
          cond: { kind: "dynTest", test: "nullish", value: receiver, type: BOOL, loc },
          then: [{ kind: "return", value: destination, loc }],
          else_: null,
          loc,
        });
      }
      for (const field of source.shape?.fields ?? []) {
        const target = shape.fields.find((candidate) => candidate.name === field.name);
        if (!target) continue; // The declared destination drops extra keys.
        const raw: IrExpr = {
          kind: "recordGet",
          obj: receiver,
          shapeId: source.shapeId,
          field: field.name,
          type: field.type,
          loc,
        };
        const lift = lowerer.widthLiftPlan(field.type, target.type);
        if (!lift) {
          lowerer.unsupported(
            "SC1090",
            expr,
            `object spread of field '${field.name}' from '${lowerer.fmt(field.type)}' into '${lowerer.fmt(target.type)}'`,
          );
        }
        const write: IrStmt = {
          kind: "recordSet",
          obj: destination,
          shapeId: type.shapeId,
          field: field.name,
          value: lowerer.applyWidthLift(lift, raw, target.type, loc),
          loc,
        };
        // Optional declared fields copy only when present (an explicit
        // undefined is a real property and overwrites an earlier value).
        // A dyn field, including a present undefined, is a real property;
        // its checked conversion runs and can overwrite an earlier value.
        const present = lowerer.recordFieldPresent(receiver, source.shapeId, field.name, loc);
        if (present.kind === "recordHas") {
          body.push({ kind: "if", cond: present, then: [write], else_: null, loc });
        } else body.push(write);
      }
      const iv = source.shape ? source.shape.indexValue : DYN;
      if (iv) {
        const keysType = arrayOf(STRING);
        const keys = varRef("keys.0", keysType, loc);
        const index = varRef("index.0", F64, loc);
        const name = varRef("key.0", STRING, loc);
        const value = varRef("value.0", iv, loc);
        locals.push(
          { id: "keys.0", name: "keys", type: keysType, mutable: false },
          { id: "index.0", name: "index", type: F64, mutable: true },
          { id: "key.0", name: "key", type: STRING, mutable: false },
          { id: "value.0", name: "value", type: iv, mutable: false },
        );
        const dispatch = shape.fields.reduceRight<IrStmt[]>((rest, field) => {
          const write = (value: IrExpr): IrStmt => ({
            kind: "recordSet",
            obj: destination,
            shapeId: type.shapeId,
            field: field.name,
            value,
            loc,
          });
          const converted = conv(iv, field, value);
          return [
            {
              kind: "if",
              cond: {
                kind: "strEq",
                negated: false,
                left: name,
                right: { kind: "strLit", value: field.name, type: STRING, loc },
                type: BOOL,
                loc,
              },
              then: "value" in converted ? [write(converted.value)] : converted.stmts(write),
              else_: rest.length > 0 ? rest : null,
              loc,
            },
          ];
        }, []);
        body.push(
          {
            kind: "varDecl",
            localId: "keys.0",
            init: source.shape
              ? {
                  kind: "recordOvfKeys",
                  obj: receiver,
                  shapeId: source.shapeId,
                  type: keysType,
                  loc,
                }
              : {
                  kind: "dynCheck",
                  value: { kind: "libCall", fn: "dyn.objKeys", args: [receiver], type: DYN, loc },
                  type: keysType,
                  loc,
                },
            loc,
          },
          {
            kind: "for",
            init: { kind: "varDecl", localId: "index.0", init: numLit(0, loc), loc },
            cond: {
              kind: "bin",
              op: "<",
              left: index,
              right: {
                kind: "arrIntrinsic",
                method: "length",
                receiver: keys,
                args: [],
                type: F64,
                loc,
              },
              type: BOOL,
              loc,
            },
            update: {
              kind: "assign",
              localId: "index.0",
              value: { kind: "bin", op: "+", left: index, right: numLit(1, loc), type: F64, loc },
              loc,
            },
            body: [
              {
                kind: "varDecl",
                localId: "key.0",
                init: { kind: "arrayGet", arr: keys, index, type: STRING, loc },
                loc,
              },
              {
                kind: "varDecl",
                localId: "value.0",
                init: source.shape
                  ? {
                      kind: "recordKeyGet",
                      obj: receiver,
                      shapeId: source.shapeId,
                      key: name,
                      overflowOnly: true,
                      type: iv,
                      loc,
                    }
                  : { kind: "dynKeyGet", value: receiver, key: name, type: DYN, loc },
                loc,
              },
              ...dispatch,
            ],
            loc,
          },
        );
      }
      body.push({ kind: "return", value: destination, loc });
      lowerer.liftedFns.push({
        name: helper,
        params: [
          { localId: "out.0", name: "out", type },
          { localId: "source.0", name: "source", type: sourceType },
        ],
        returnType: type,
        locals,
        body,
        loc,
      });
      // Publish only a fully checked helper: rejected conversions must not
      // leave an entry that a later literal could reuse without a body.
      lowerer.valueHelpers.set(key, helper);
    }
    return helper;
  };
  for (const source of srcs) {
    if (source.arms && source.value.type.kind === "union") {
      // Evaluate the union once, then copy the running arm's own keys.
      const unionType = source.value.type;
      const held = lowerer.declareHiddenLocal("%declMergeSource", unionType);
      const heldRef = varRef(held.id, unionType, loc);
      stmts.push({ kind: "varDecl", localId: held.id, init: source.value, loc });
      for (const arm of source.arms) {
        const armType: IrType = { kind: "record", shapeId: arm.shapeId };
        const helper = mergeHelper(
          { value: heldRef, shapeId: arm.shapeId, shape: arm.shape },
          armType,
        );
        stmts.push({
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: unionType.unionId,
            tag: arm.tag,
            negated: false,
            value: heldRef,
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "exprStmt",
              expr: {
                kind: "call",
                callee: helper,
                args: [
                  outRef,
                  {
                    kind: "unionNarrow",
                    unionId: unionType.unionId,
                    tag: arm.tag,
                    value: heldRef,
                    type: armType,
                    loc,
                  },
                ],
                type,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        });
      }
      continue;
    }
    const helper = mergeHelper(source, source.value.type);
    stmts.push({
      kind: "exprStmt",
      expr: { kind: "call", callee: helper, args: [outRef, source.value], type, loc },
      loc,
    });
  }
  return lowerer.keyOrder.declaredMerge(
    { kind: "seqExpr", stmts, result: outRef, type, loc },
    {
      outLocalId: out.id,
      sources: srcs.map((source) => source.value.type),
      noteable:
        recordMayKeepSource(lowerer, type) &&
        srcs.every((source) => {
          if (source.value.type.kind === "dyn") return true;
          if (source.value.type.kind !== "record") return false;
          const sourceShape = lowerer.shapes.get(source.value.type.shapeId);
          // A dictionary (`Record<string, unknown>`) boxes from its overflow
          // map in the order its keys were inserted. A hybrid shape boxes
          // its declared fields first and only then its overflow, so its
          // boxed order is not the copy's; such a source stays out of the
          // kept merge (its declared keys would be ordered by declaration).
          return (
            (sourceShape === undefined ||
              sourceShape.indexValue === undefined ||
              sourceShape.fields.length === 0) &&
            lowerer.dynConvertible(source.value.type)
          );
        }),
    },
  );
}

/** The value of a shorthand property (`{ x }`): the binding `x` refers to.
 * The property name's own symbol is the PROPERTY, so resolution goes
 * through getShorthandAssignmentValueSymbol. */
/** `{ TypeError }`: a stdlib global in shorthand position reads as the value
 * its name reads as elsewhere (the interned constructor or function value),
 * or null when the global has no such value. The shorthand's name carries
 * the property's symbol, so the identifier path cannot resolve it. */
function shorthandBuiltinValue(
  lowerer: Lowerer,
  prop: ts.ShorthandPropertyAssignment,
): IrExpr | null {
  const symbol = lowerer.checker.getShorthandAssignmentValueSymbol(prop);
  if (!symbol || !lowerer.isStdlibSymbol(symbol)) return null;
  const js = isJsSourceFile(ts.getSourceFileOfNode(prop));
  const name = ts.symbolName(symbol);
  return (
    (js ? builtinNamespaceValue(lowerer, name, locOf(prop.name)) : null) ??
    builtinGlobalValue(name, locOf(prop.name), js) ??
    tsUntypedGlobalValue(lowerer, prop.name as ts.Identifier, name, locOf(prop.name))
  );
}

export function lowerShorthandValue(
  lowerer: Lowerer,
  prop: ts.ShorthandPropertyAssignment,
): IrExpr {
  // 7 types the shorthand's name as PropertyName; it is always an
  // Identifier (the grammar allows nothing else in shorthand position).
  const propName = prop.name as ts.Identifier;
  const loc = locOf(propName);
  const symbol = lowerer.checker.getShorthandAssignmentValueSymbol(prop);
  // Import identifiers in shorthand position carry the property's symbol,
  // so the ordinary identifier expression path cannot resolve them.
  const builtin = lowerer.builtinImportOf(propName);
  if (builtin) {
    const callable = lowerer.lowerBuiltinCallableValue(builtin, loc);
    if (callable) return callable;
  }
  const builtinValue = shorthandBuiltinValue(lowerer, prop);
  if (builtinValue) return builtinValue;
  // A Node island's export (`{ compare }`): the value the long form
  // `{ compare: compare }` reads.
  if (isIslandImportBinding(lowerer, propName)) return lowerer.lowerExpr(propName);
  if (symbol) {
    if (lowerer.ctx.selfSymbol === symbol) {
      return { kind: "selfRef", type: lowerer.ctx.selfType!, loc };
    }
    // A createRequire loader (`{ load }`): the value the long form
    // `{ load: load }` reads.
    const loader = createRequireLoaderValue(lowerer, propName, loc);
    if (loader !== null) return loader;
    // A binding whose storage can hold undefined that the checker's type
    // here has dropped (a missing-element read) keeps its stored union,
    // exactly like the long form `{ name: name }`: the field records
    // absence instead of an unchecked extraction of the present arm.
    const stored = runtimeOptionalStorageOperand(lowerer, propName);
    if (stored) return stored;
    const local = lowerer.resolveKey(symbol, propName);
    // A catch binding reads like the long form `{ reason: reason }`.
    if (local?.type.kind === "caught") return lowerer.caughtRead(propName, local, loc);
    if (local) {
      return lowerer.maybeNarrow(
        { kind: "varRef", localId: local.id, type: local.type, loc },
        propName,
      );
    }
    const resolved =
      symbol.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
    lowerer.flushDeferred(resolved);
    const g = lowerer.globalsBySymbol.get(resolved);
    if (g) {
      return lowerer.maybeNarrow({ kind: "varRef", localId: g.id, type: g.type, loc }, propName);
    }
    const sig = lowerer.fnSigsBySymbol.get(resolved);
    const decl = resolved.declarations[0];
    if (
      sig &&
      decl &&
      ts.isFunctionDeclaration(decl) &&
      (ts.isSourceFile(decl.parent) ||
        (decl.parent !== undefined && lowerer.nsBlocks.get(decl.parent) === "flattened"))
    ) {
      lowerer.noteEdge(sig.name);
      const funcType: IrType = {
        kind: "func",
        params: sig.params.filter((p) => p.mode !== "dynRest").map((p) => p.type),
        ret: sig.returnType,
        ...(sig.params.some((p) => p.mode === "dynRest") ? { rest: true as const } : {}),
      };
      lowerer.requireExactArityValue(prop, propName, sig.params, funcType);
      return { kind: "closure", fnName: sig.name, captures: [], type: funcType, loc };
    }
    const generic = lowerer.genericFnsBySymbol.get(resolved);
    if (generic) return lowerer.lowerGenericFnValue(propName, generic);
    // A program class name (`{ parse, TomlError }`, an imported class
    // included): the class object, exactly the long form `{ C: C }`.
    // Generic classes keep the identifier path's contextual pinning.
    const classInfo = lowerer.classBySymbol.get(resolved);
    if (classInfo && !classInfo.generic) {
      const decoratedGlobal = classInfo.classDecorators?.valueGlobalId;
      if (decoratedGlobal !== undefined) {
        return {
          kind: "varRef",
          localId: decoratedGlobal,
          type: { kind: "classval", className: classInfo.def.name },
          loc,
        };
      }
      return lowerer.classValueRef(classInfo, propName);
    }
    // A standard-library global (`{ Date }`): the value the long form
    // `{ Date: Date }` reads.
    if (lowerer.isStdlibSymbol(resolved)) return lowerer.lowerExpr(propName);
    // An enum (`{ Level }`): its object, as the long form reads it.
    const enumObject = lowerEnumObjectValue(lowerer, propName, resolved);
    if (enumObject) return enumObject;
  }
  lowerer.rejectUnresolvedSymbol(
    symbol
      ? symbol.flags & ts.SymbolFlags.Alias
        ? lowerer.checker.getAliasedSymbol(symbol)
        : symbol
      : null,
    propName.text,
    prop,
    `the reference to '${propName.text}' (a binding form with no lowering)`,
  );
}

/** Rejects the method's own receiver, including lexical captures in
 * arrows. Nested ordinary functions bind their own ambient receiver. */
export function rejectThisInObjectMethod(lowerer: Lowerer, node: ts.Node): void {
  const at = thisInObjectMethod(node);
  if (at !== null) {
    lowerer.unsupported("SC1090", at, "references to 'this' in object literal methods");
  }
}

/** The first `this` a method body reads — its own receiver, including a
 * lexical capture in an arrow, but not a nested ordinary function's, which
 * binds its own ambient receiver. */
export function thisInObjectMethod(node: ts.Node): ts.Node | null {
  if (
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isAccessor(node)
  )
    return null;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return node;
  let found: ts.Node | null = null;
  ts.forEachChild(node, (child) => {
    if (found === null) found = thisInObjectMethod(child);
  });
  return found;
}

/** The accessor twin of rejectThisInObjectMethod: a get/set accessor body
 * referencing `this` (`get x() { return this._x }`). The accessor lowers
 * as a closure stored IN the record — passing the record as a receiver
 * would capture the value under construction (an RC cycle), and the
 * generic lexical-this walk would incorrectly bind an ENCLOSING method's
 * `this`; the fence names the fix (capture a binding instead). */
function rejectThisInObjectAccessor(lowerer: Lowerer, node: ts.Node): void {
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    lowerer.unsupported(
      "SC1090",
      node,
      "references to 'this' in object literal get/set accessors (the accessor lowers as a captured closure with no receiver — read a captured binding instead)",
    );
  }
  ts.forEachChild(node, (child) => rejectThisInObjectAccessor(lowerer, child));
}

/** Whether a spread source is an ES module namespace binding
 * (`import * as path`); a default import, a require and a named
 * sub-namespace are module objects. */
function isNamespaceImport(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (!ts.isIdentifier(expr)) return false;
  const decl = lowerer.checker.getSymbolAtLocation(expr)?.declarations[0];
  return decl !== undefined && ts.isNamespaceImport(decl);
}
