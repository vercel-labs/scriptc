/* Enum lowering: TypeScript enums fold to their COMPILE-TIME CONSTANT
 * member values — exactly the numbers/strings tsc's own emit stores on the
 * enum object (and inlines for const enums), so every member read is a
 * literal. The enum OBJECT is built only for an enum some code uses as a
 * value (enum-objects.ts). What lowers:
 *   - `E.A` / `E["A"]` member reads (auto-incremented, explicit, and
 *     const-foldable initializers per tsc's own constant computation —
 *     the checker's getConstantValue is the single source of truth);
 *   - `E[0]` REVERSE-mapping reads with a compile-time-constant index:
 *     numeric enums get reverse entries member-by-member in declaration
 *     order (later duplicates overwrite — JS assignment order), string
 *     members never do, and tsc types the read `string` — an index no
 *     member carries is Node's `undefined`, which that type cannot carry,
 *     so it fences instead of lying;
 *   - `E[n]` with a RUNTIME number: the reverse lookup, answering the
 *     member name or undefined by comparing against each member value;
 *   - the DECLARATION itself, to nothing — constant initializers have no
 *     observable evaluation, and the object's creation is unobservable
 *     unless the object is USED as a value; then the statement of the
 *     enum's last declaration builds it (enum-objects.ts);
 *   - ambient (`declare`) enums, const included: Node's transform emits
 *     nothing for the declaration (and does NOT inline ambient const
 *     members the way tsc's emit would — Node is the oracle, measured),
 *     so nothing defines the OBJECT — member reads compile to the
 *     catchable ReferenceError "<E> is not defined" at the access, the
 *     `declare const __VERSION__` stance exactly. One exception: an
 *     ambient enum the type companion of a runtime module the program
 *     compiles (a `.d.mts` beside its `.mjs`) declares off an EXPORTED
 *     binding of that module describes an object the module exports, so
 *     its member reads evaluate that value. A sibling declaration's
 *     `declare global` or plain top-level `declare enum` is not such an
 *     export and keeps the ReferenceError; a namespace the module exports
 *     under any name, `global` included, is.
 * What fences: computed members (their initializers are runtime
 * expressions Node evaluates when the declaration executes), and the
 * object of an enum that has no closed layout (enum-object-layout.ts).
 * The TYPE side lives in type-mapper.ts (enum types map to their underlying
 * primitives) — see mapType's EnumLike branch. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { locOf } from "../program.js";
import { BOOL, DYN, F64, type IrExpr, type IrStmt, STRING, UNDEFINED_T } from "../../ir/ir.js";
import { nodeThrowExpr } from "../../ir/build.js";
import { lowerEnumObjectInit } from "./enum-objects.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";

/** The member's source-name text (identifiers and string-literal names —
 * the only name forms tsc allows on enum members). */
function memberNameText(member: ts.EnumMember): string {
  const n = member.name;
  return ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : ts.getTextOfNode(n);
}

/** Ambient: a `declare`d declaration, one living in a .d.ts, or one nested
 * in a `declare namespace` (the enclosing declaration is ambient too, and
 * defines no runtime object). */
function isAmbientEnumDecl(decl: ts.EnumDeclaration): boolean {
  if (
    (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0 ||
    ts.getSourceFileOfNode(decl).isDeclarationFile
  )
    return true;
  for (let p = decl.parent; p !== undefined; p = p.parent) {
    if (
      ts.isModuleDeclaration(p) &&
      (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Ambient) !== 0
    )
      return true;
    if (ts.isSourceFile(p)) break;
  }
  return false;
}

/** An ambient enum whose declaration file is the type companion of a
 * runtime module the program compiles (`.d.mts` beside `.mjs`, `.d.ts`
 * beside `.js`, `.d.cts` beside `.cjs`) AND whose declaration hangs off an
 * exported binding of that module (see
 * `Lowerer.enumTwinOwnedByModuleExport`). The enum object is whatever that
 * module exports at run time, so a member read evaluates that value instead
 * of reporting the declaration-only ReferenceError. False for a declaration
 * with no runtime sibling, and for a sibling declaration's `declare global`
 * or plain top-level `declare enum` (neither is part of the module's exports). */
function twinDeclaredEnum(lowerer: Lowerer, decls: readonly ts.EnumDeclaration[]): boolean {
  if (decls.length === 0) return false;
  return decls.every((decl) => lowerer.enumTwinOwnedByModuleExport(decl));
}

/** True for receivers whose evaluation is effect-free — a bare identifier
 * or a dotted identifier chain. Folding a member read DROPS the receiver
 * expression, which is only sound when evaluating it could not have been
 * observed. (Any other receiver shape falls through to the ordinary
 * property paths and their fences.) */
function effectFreeReceiver(e: ts.Expression): boolean {
  let cur = e;
  while (
    ts.isParenthesizedExpression(cur) ||
    (ts.isPropertyAccessExpression(cur) && !cur.questionDotToken)
  ) {
    cur = cur.expression;
  }
  return ts.isIdentifier(cur);
}

/** The access-site chokepoint, tried FIRST by both the property- and
 * element-access lowerings: claims enum member reads (fold to the constant)
 * and enum reverse-mapping reads. Null when the access is not enum-shaped
 * at all — the caller's ordinary paths apply. */
export function lowerEnumAccess(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): IrExpr | null {
  if (ts.isPropertyAccessExpression(expr)) {
    const sym = lowerer.checker.getSymbolAtLocation(expr.name);
    if (sym && sym.flags & ts.SymbolFlags.EnumMember) {
      const decl = sym.valueDeclaration;
      if (decl && ts.isEnumMember(decl) && effectFreeReceiver(expr.expression)) {
        return lowerEnumMemberRead(lowerer, expr, decl);
      }
    }
    return null;
  }
  // Element access: tsgo answers no symbol at the access node itself, so
  // both key forms resolve through the RECEIVER's enum symbol: a bare name,
  // or the member name of a qualified reference (`ns.E[0]`).
  const recvExpr = expr.expression;
  const qualified =
    ts.isPropertyAccessExpression(recvExpr) &&
    !recvExpr.questionDotToken &&
    effectFreeReceiver(recvExpr.expression)
      ? recvExpr
      : null;
  const recv = qualified === null ? recvExpr : qualified.name;
  if (!ts.isIdentifier(recv)) return null;
  // A qualified reference (`ns.E[0]`: the receiver is the property access
  // `ns.E`) names the enum through the member symbol; the bare identifier
  // resolves as a value. Resolving the property name as a value finds
  // nothing, so the ambient namespace enum used to miss the enum path and
  // the ordinary element read validated the runtime object against the
  // checker's reverse-map type.
  let recvSym = qualified === null ? lowerer.resolveValueSymbol(recv) : undefined;
  if (qualified !== null) {
    let sym = lowerer.checker.getSymbolAtLocation(qualified.name);
    if (sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0)
      sym = lowerer.checker.getAliasedSymbol(sym);
    recvSym = sym;
  }
  if (!recvSym || !(recvSym.flags & ts.SymbolFlags.Enum)) return null;
  const decls = recvSym.declarations.filter((d): d is ts.EnumDeclaration =>
    ts.isEnumDeclaration(d),
  );
  if (decls.length === 0) return null;
  let key = expr.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  // A twin-declared enum's object is the runtime module's value
  // (bfc4bcf59b): a keyed read evaluates that object and answers what it
  // holds. The checker can only describe the declaration's index signature —
  // a numeric enum's reverse map, `string | undefined` — while the runtime
  // object is whatever the module built (`Kind[2]` may answer a member name,
  // a number, or nothing), so the read stays checked-dynamic instead of
  // being validated against that declared type.
  if (twinDeclaredEnum(lowerer, decls)) {
    return {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
      key: lowerer.coerceToExpected(lowerer.lowerExpr(key), DYN),
      type: DYN,
      loc: locOf(expr),
    };
  }
  // `E["A"]` — the FORWARD member read in element clothing: find the named
  // member (merged declarations scan in declaration order).
  if (ts.isStringLiteralLike(key)) {
    for (const d of decls) {
      for (const member of d.members.nodes) {
        if (memberNameText(member) === key.text) return lowerEnumMemberRead(lowerer, expr, member);
      }
    }
    // tsc resolved the name (or rejected the program); nothing to claim.
    return null;
  }
  return lowerEnumReverseRead(lowerer, expr, recvSym, decls, key);
}

/** Whether `access` is an enum member read (`E.A`): a constant, never a
 * field of the enum's object, whichever path asks. */
export function isEnumMemberRead(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  if (lowerer.enumObjects.size === 0 || !ts.isIdentifier(access.name)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(access.name);
  return symbol !== undefined && (symbol.flags & ts.SymbolFlags.EnumMember) !== 0;
}

/** Whether `E[key]` is a reverse lookup through a runtime number, which
 * reads undefined for a value no member has (lowerEnumNumberRead). The
 * storage analysis asks before any body lowers, so a binding initialized
 * from such a read can hold the miss. */
export function enumNumberReadMayMiss(lowerer: Lowerer, expr: ts.ElementAccessExpression): boolean {
  const recvExpr = expr.expression;
  const recv = ts.isPropertyAccessExpression(recvExpr) ? recvExpr.name : recvExpr;
  if (!ts.isIdentifier(recv)) return false;
  let symbol = lowerer.checker.getSymbolAtLocation(recv);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  if (symbol === undefined || !(symbol.flags & ts.SymbolFlags.Enum)) return false;
  let key = expr.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (ts.isStringLiteralLike(key) || foldConstIndex(lowerer, key) !== null) return false;
  return isNumberKeyType(lowerer.typeOf(key));
}

/** A key the checker types as a number: `number`, a numeric literal, or a
 * union of those (a numeric enum's own type, `E[level]`). */
function isNumberKeyType(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.NumberLike) !== 0 ||
    (type.isUnionType() &&
      ts.constituentTypes(type).every((t) => (t.flags & ts.TypeFlags.NumberLike) !== 0))
  );
}

/** The identifier a property chain's member reads are rooted at. */
function enumReceiverRoot(e: ts.Expression): ts.Expression {
  let root = e;
  while (
    (ts.isPropertyAccessExpression(root) && !root.questionDotToken) ||
    ts.isParenthesizedExpression(root)
  )
    root = root.expression;
  return root;
}

/** Whether the property chain `e` is rooted at an expression that lowers to
 * a runtime value, so its members are ordinary property reads. */
function enumReceiverRootHasValue(lowerer: Lowerer, e: ts.Expression): boolean {
  const root = enumReceiverRoot(e);
  if (!ts.isIdentifier(root)) return false;
  const sym = lowerer.resolveValueSymbol(root);
  if (!sym) return false;
  // A `declare namespace` root names no runtime object: its members are
  // missing at run time, the ambient enum's own stance below.
  const decl = sym.valueDeclaration;
  if (
    decl !== undefined &&
    ts.isModuleDeclaration(decl) &&
    ((ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0 ||
      ts.getSourceFileOfNode(decl).isDeclarationFile)
  )
    return false;
  return tryLowerExpression(lowerer, root) !== null;
}

/** One member read, folded to its constant — or the ambient/computed
 * stories (see the module comment). `expr` is the access carrying the
 * source span; `member` the resolved member declaration. */
function lowerEnumMemberRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  member: ts.EnumMember,
): IrExpr | null {
  const enumDecl = member.parent;
  if (!ts.isEnumDeclaration(enumDecl)) return null;
  const loc = locOf(expr);
  // The declaration describes an object the compiled module exports: read
  // that value, not the declaration-only ReferenceError.
  if (twinDeclaredEnum(lowerer, [enumDecl])) return null;
  if (isAmbientEnumDecl(enumDecl)) {
    // An ambient enum's OBJECT is never defined — Node's transform emits
    // nothing for `declare enum` AND `declare const enum` alike (it does
    // NOT inline ambient const members the way tsc's emit would; Node is
    // the oracle, measured). Stdlib/@types/node declarations describe real
    // runtime values, so SC2020-family member fences own those. A user's
    // `declare enum` follows the
    // `declare const __VERSION__` stance: ReferenceError at the access.
    const sf = ts.getSourceFileOfNode(enumDecl);
    if (lowerer.isStdlibFile(sf)) return null;
    // An enum nested in a namespace describes a member of the namespace's
    // runtime object (`export declare namespace proto { namespace History {
    // enum Kind … } }` paired with a JavaScript value): the member read is
    // an ordinary property read on that object, not the ReferenceError a
    // root ambient enum declaration takes. Only when the receiver chain's
    // root lowers to a value: a namespace that exists only as a declaration
    // (`declare namespace N { enum E … }`) has no object to read.
    if (
      ts.isModuleBlock(enumDecl.parent) &&
      ts.isModuleDeclaration(enumDecl.parent.parent) &&
      enumReceiverRootHasValue(lowerer, expr.expression)
    )
      return null;
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
    if (!declared || declared.kind === "void") return null;
    // Node's ReferenceError names the root of the member chain: the enum
    // itself for a root declaration, the namespace for `N.E.A`.
    const root = enumReceiverRoot(expr.expression);
    const missing = ts.isIdentifier(root) ? root.text : enumDecl.name.text;
    return {
      kind: "libCall",
      fn: "global.undefRead",
      args: [{ kind: "strLit", value: missing, type: STRING, loc }],
      type: declared,
      loc,
    };
  }
  const value = lowerer.checker.getConstantValue(member);
  if (value === undefined || (typeof value === "number" && Number.isNaN(value))) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `the enum member '${enumDecl.name.text}.${memberNameText(member)}' (its value is not a compile-time constant — the initializer runs when the declaration executes)`,
    );
  }
  return typeof value === "string"
    ? { kind: "strLit", value, type: STRING, loc }
    : { kind: "numLit", value, type: F64, loc };
}

/** `E[<number>]` — the reverse mapping. Numeric members write reverse
 * entries in declaration order (merged declarations included), so the LAST
 * member carrying the index's value answers, exactly the object JS builds.
 * Only compile-time-constant indices lower; a matchless constant index is
 * Node's undefined, which the read's `string` type cannot carry — both
 * fence by name. */
function lowerEnumReverseRead(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
  recvSym: ts.Symbol,
  decls: readonly ts.EnumDeclaration[],
  key: ts.Expression,
): IrExpr | null {
  const loc = locOf(expr);
  const enumName = ts.symbolName(recvSym);
  // Ambient: no object exists — the member-read stance. A member read
  // through a namespace whose value exists at run time is an ordinary
  // keyed read on that object instead (the declaration is ambient but the
  // namespace value is not).
  if (decls.every((d) => isAmbientEnumDecl(d))) {
    if (decls.some((d) => lowerer.isStdlibFile(ts.getSourceFileOfNode(d)))) {
      return null;
    }
    if (enumReceiverRootHasValue(lowerer, expr.expression)) {
      // The namespace value is the object: read the key from it, answering
      // whatever it holds (a plain JavaScript object paired with the
      // declaration may carry neither a reverse mapping nor a member).
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN),
        key: lowerer.coerceToExpected(lowerer.lowerExpr(key), DYN),
        type: DYN,
        loc,
      };
    }
    const root = enumReceiverRoot(expr.expression);
    const missing = ts.isIdentifier(root) ? root.text : enumName;
    return {
      kind: "libCall",
      fn: "global.undefRead",
      args: [{ kind: "strLit", value: missing, type: STRING, loc }],
      type: STRING,
      loc,
    };
  }
  // A mix of ambient and runtime declarations would need per-member
  // existence tracking; nothing needs it — fence through the generic path.
  if (decls.some((d) => isAmbientEnumDecl(d))) return null;
  const idx = foldConstIndex(lowerer, key);
  const keyType = lowerer.typeOf(key);
  if (
    idx === null &&
    ((keyType.flags & ts.TypeFlags.StringLike) !== 0 ||
      (keyType.isUnionType() &&
        ts.constituentTypes(keyType).every((t) => (t.flags & ts.TypeFlags.StringLike) !== 0)))
  ) {
    return lowerEnumKeyRead(lowerer, expr, decls, key);
  }
  if (idx === null && isNumberKeyType(keyType)) {
    return lowerEnumNumberRead(lowerer, expr, decls, key);
  }
  if (idx === null) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `enum lookups through a key that is neither a number nor a string ('${enumName}[key]' — the key's type decides between the reverse and the member lookup)`,
    );
  }
  let name: string | null = null;
  for (const d of decls) {
    for (const member of d.members.nodes) {
      const v = lowerer.checker.getConstantValue(member);
      if (typeof v === "number" && v === idx) name = memberNameText(member);
    }
  }
  if (name === null) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `'${enumName}[${idx}]' (no member of '${enumName}' has this value — Node answers undefined, which the reverse mapping's 'string' type cannot carry)`,
    );
  }
  return { kind: "strLit", value: name, type: STRING, loc };
}

/** `E[n]` with a RUNTIME number — the reverse lookup. The key's property
 * name is the number's string form, which equals a reverse entry's exactly
 * when the two numbers are equal (both zeros spell "0"; no member is NaN),
 * and never a member name or an inherited one: neither can be a numeric
 * spelling. So the key evaluates once and compares against each member
 * value, the last member holding a value answering as in the object tsc's
 * emit builds, and any other number reads undefined. */
function lowerEnumNumberRead(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
  decls: readonly ts.EnumDeclaration[],
  key: ts.Expression,
): IrExpr {
  const loc = locOf(expr);
  const enumName = decls[0]!.name.text;
  const names = new Map<number, string>();
  for (const d of decls) {
    for (const member of d.members.nodes) {
      const value = lowerer.checker.getConstantValue(member);
      if (value === undefined || (typeof value === "number" && Number.isNaN(value)))
        lowerer.unsupported(
          "SC1090",
          expr,
          `'${enumName}[key]' over an enum with computed members`,
        );
      if (typeof value === "number") names.set(value === 0 ? 0 : value, memberNameText(member));
    }
  }
  const resultType = lowerer.withUndefinedArm(STRING);
  const keyValue = lowerer.coerceToExpected(lowerer.lowerExpr(key), F64);
  const keyLocal = lowerer.declareHiddenLocal("%enumKey", F64);
  const keyRef: IrExpr = { kind: "varRef", localId: keyLocal.id, type: F64, loc };
  let result: IrExpr = lowerer.coerceToExpected(
    { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
    resultType,
  );
  for (const [value, name] of [...names].reverse()) {
    result = {
      kind: "ternary",
      cond: {
        kind: "bin",
        op: "===",
        left: keyRef,
        right: { kind: "numLit", value, type: F64, loc },
        type: BOOL,
        loc,
      },
      then: lowerer.coerceToExpected(
        { kind: "strLit", value: name, type: STRING, loc },
        resultType,
      ),
      else_: result,
      type: resultType,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: keyLocal.id, init: keyValue, loc }],
    result,
    type: resultType,
    loc,
  };
}

/** Object.prototype members every enum object inherits: a runtime key
 * naming one reads a function, which the member value types cannot hold. */
const OBJECT_PROTOTYPE_KEYS = new Set([
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "__proto__",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
]);

/** `E[key]` with a RUNTIME string key (`Color[name as keyof typeof
 * Color]` — the name-to-value lookup): the key evaluates once and is
 * compared against every member NAME, each hit answering that member's
 * constant, exactly the forward entries tsc's emit stores. A key naming no
 * member is Node's undefined, so the read carries an undefined arm. Keys
 * Node would answer from elsewhere on the object throw a named runtime
 * refusal instead of a wrong value: a numeric member's reverse entry (its
 * value spelled as a string — Node answers the member NAME) and the
 * inherited Object.prototype members. */
function lowerEnumKeyRead(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
  decls: readonly ts.EnumDeclaration[],
  key: ts.Expression,
): IrExpr {
  const loc = locOf(expr);
  const enumName = decls[0]!.name.text;
  const valueType = lowerer.mapTypeOf(lowerer.typeOf(expr));
  if (valueType === null) lowerer.badType(expr, lowerer.typeOf(expr));
  const resultType = lowerer.withUndefinedArm(valueType);
  const keyValue = lowerer.coerceToExpected(lowerer.lowerExpr(key), STRING);
  const keyLocal = lowerer.declareHiddenLocal("%enumKey", STRING);
  const keyRef: IrExpr = { kind: "varRef", localId: keyLocal.id, type: STRING, loc };
  const matches = (text: string): IrExpr => ({
    kind: "strEq",
    negated: false,
    left: keyRef,
    right: { kind: "strLit", value: text, type: STRING, loc },
    type: BOOL,
    loc,
  });
  const refusal = (what: string): IrExpr =>
    nodeThrowExpr(
      0,
      "SC1090",
      `${what} through a runtime key ('${enumName}[key]') is not supported yet`,
      resultType,
      loc,
    );
  const arms: { cond: IrExpr; value: IrExpr }[] = [];
  const names = new Set<string>();
  const reverse = new Set<string>();
  for (const d of decls) {
    for (const member of d.members.nodes) {
      const name = memberNameText(member);
      const constant = lowerEnumMemberRead(lowerer, expr, member);
      if (constant === null)
        lowerer.unsupported("SC1090", expr, `'${enumName}[key]' over this enum`);
      if (!names.has(name)) {
        names.add(name);
        arms.push({ cond: matches(name), value: lowerer.coerceToExpected(constant, resultType) });
      }
      const value = lowerer.checker.getConstantValue(member);
      if (typeof value === "number") reverse.add(String(value));
    }
  }
  for (const text of reverse) {
    if (names.has(text)) continue;
    arms.push({ cond: matches(text), value: refusal("enum reverse lookups") });
  }
  for (const text of OBJECT_PROTOTYPE_KEYS) {
    if (names.has(text) || reverse.has(text)) continue;
    arms.push({ cond: matches(text), value: refusal("inherited enum object members") });
  }
  let result: IrExpr = { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  result = lowerer.coerceToExpected(result, resultType);
  for (let i = arms.length - 1; i >= 0; i--) {
    const arm = arms[i]!;
    result = {
      kind: "ternary",
      cond: arm.cond,
      then: arm.value,
      else_: result,
      type: resultType,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: keyLocal.id, init: keyValue, loc }],
    result,
    type: resultType,
    loc,
  };
}

/** A compile-time-constant NUMERIC index: a numeric literal, its negation,
 * or an enum member read whose constant is a number. */
function foldConstIndex(lowerer: Lowerer, e: ts.Expression): number | null {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  if (ts.isNumericLiteral(x)) return Number(x.text);
  if (
    ts.isPrefixUnaryExpression(x) &&
    x.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(x.operand)
  ) {
    return -Number(x.operand.text);
  }
  if (ts.isPropertyAccessExpression(x)) {
    const sym = lowerer.checker.getSymbolAtLocation(x.name);
    if (sym && sym.flags & ts.SymbolFlags.EnumMember) {
      const decl = sym.valueDeclaration;
      if (decl && ts.isEnumMember(decl)) {
        const v = lowerer.checker.getConstantValue(decl);
        if (typeof v === "number") return v;
      }
    }
  }
  return null;
}

/** The declaration statement. Ambient declarations emit nothing (Node's
 * type stripping drops them too). Runtime declarations whose members are
 * ALL compile-time constants also emit nothing: constant initializers have
 * no observable evaluation, member reads fold at their sites, and the
 * object's creation is only observable through object-valued uses: an
 * enum with one builds its object here (enum-objects.ts). A computed
 * member's initializer is a runtime expression
 * Node evaluates at the declaration — dropping it would be observable, so
 * the declaration fences on that member. */
export function lowerEnumDeclaration(lowerer: Lowerer, stmt: ts.EnumDeclaration): IrStmt[] | null {
  if (isAmbientEnumDecl(stmt)) return null;
  for (const member of stmt.members.nodes) {
    if (lowerer.checker.getConstantValue(member) === undefined) {
      lowerer.unsupported(
        "SC1090",
        member,
        `enums with computed members ('${memberNameText(member)}' — the initializer is a runtime expression evaluated when the declaration executes; only compile-time-constant enum members lower)`,
      );
    }
  }
  return lowerEnumObjectInit(lowerer, stmt);
}
