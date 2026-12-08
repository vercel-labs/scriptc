import * as ts from "../ts7/adapter.js";
import {
  bindingEarlyUse7,
  cjsExportDiscardReason,
  isCjsExportTableLiteral,
  isModuleExportsAccess,
} from "../program.js";
import { withoutParentheses } from "../outer-expressions.js";
import type { Lowerer } from "./lowerer.js";
import type { ClassInfo } from "./lower-classes.js";
import { positionTag } from "./structural-positions.js";
import { STRING, SYMBOL_T, type IrExpr, type IrType, type SrcLoc } from "../../ir/ir.js";

export type ClassSymbolIdentity = ts.Symbol | string;

export interface ClassSymbolKey {
  /** The declaring symbol when the key comes from one (a module-scope const
   * or a well-known Symbol member). A direct `Symbol.for("...")` key names
   * the registry entry with no symbol of its own. */
  sym?: ts.Symbol;
  /** Registry keys share identity across bindings and modules; ordinary
   * Symbol() calls retain the declaring binding's distinct identity;
   * registry keys carry the registry name. */
  identity: ClassSymbolIdentity;
  fieldName: string;
}

const FIELD_PREFIX = "%symbol:";

function constantSymbolDescription(
  lowerer: Lowerer,
  expression: ts.Expression,
  seen = new Set<ts.Symbol>(),
): string | null {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (ts.isStringLiteralLike(expression)) return expression.text;
  // A template of constants spells its own description (the AI SDK's
  // `Symbol.for(\`vercel.ai.gateway.error.${name}\`)`): fold every part
  // through the same rule. Each part folds with its own `seen` copy, so
  // the same constant may appear in more than one substitution.
  if (ts.isTemplateExpression(expression)) {
    let out = expression.head.text;
    for (const span of expression.templateSpans.nodes) {
      const part = constantSymbolDescription(lowerer, span.expression, new Set(seen));
      if (part === null) return null;
      out += part + span.literal.text;
    }
    return out;
  }
  // A `+` of two constant strings is their concatenation. Numbers would
  // need ToString's own spelling, so only strings fold here.
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = constantSymbolDescription(lowerer, expression.left, new Set(seen));
    if (left === null) return null;
    const right = constantSymbolDescription(lowerer, expression.right, new Set(seen));
    return right === null ? null : left + right;
  }
  if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return null;
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  if (!ts.isIdentifier(name)) return null;
  const symbol = lowerer.resolveValueSymbol(name);
  if (!symbol || seen.has(symbol)) return null;
  seen.add(symbol);
  const declaration = symbol.valueDeclaration;
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    !declaration.initializer ||
    !ts.isVariableDeclarationList(declaration.parent) ||
    !(declaration.parent.flags & ts.NodeFlags.Const)
  )
    return null;
  return constantSymbolDescription(lowerer, declaration.initializer, seen);
}

export function symbolFieldDisplayName(field: string): string {
  // Drop the table ordinal and the identity tag: both exist to keep two
  // slots apart, and Node prints neither.
  return field
    .slice(FIELD_PREFIX.length)
    .replace(/^\d+:/, "")
    .replace(/%[0-9a-f]+$/, "");
}

/** CopyDataProperties includes symbols, unlike the string-keyed view used
 * by Object.keys/JSON. Refuse known symbol-bearing sources before boxing
 * erases their class type. A spread call argument supplies sources from
 * its array/tuple elements, rather than copying the container itself. */
export function fenceSymbolFieldCopy(
  lowerer: Lowerer,
  node: ts.Node,
  type: IrType,
  spread = false,
): void {
  if (type.kind === "union") {
    for (const arm of lowerer.unions.get(type.unionId)?.arms ?? [])
      fenceSymbolFieldCopy(lowerer, node, arm, spread);
  } else if (spread) {
    if (type.kind === "array") fenceSymbolFieldCopy(lowerer, node, type.elem);
    else if (type.kind === "record") {
      const shape = lowerer.shapes.get(type.shapeId);
      if (shape?.tuple)
        for (const field of shape.fields) fenceSymbolFieldCopy(lowerer, node, field.type);
    }
  } else if (type.kind === "object" && lowerer.classes.get(type.className)?.symbolFields?.size) {
    lowerer.unsupported(
      "SC1031",
      node,
      "copying class instances with symbol-keyed fields (the copied symbols have no record form)",
    );
  }
}

/** The registry name util.inspect.custom denotes. */
export const INSPECT_CUSTOM_DESCRIPTION = "nodejs.util.inspect.custom";
/** The method slot of a class's `[util.inspect.custom]` member. */
export const INSPECT_CUSTOM_MEMBER = `${FIELD_PREFIX}Symbol(${INSPECT_CUSTOM_DESCRIPTION})`;

/** The registry name util.promisify.custom denotes. */
export const PROMISIFY_CUSTOM_DESCRIPTION = "nodejs.util.promisify.custom";

/** `.custom` over one of node:util's functions: a named import, the module
 * namespace (`util.<member>`) or the CommonJS `util_1.<member>`. */
function isUtilFunctionCustomAccess(
  lowerer: Lowerer,
  expr: ts.Expression,
  member: string,
): boolean {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isPropertyAccessExpression(expr) || expr.questionDotToken) return false;
  if (!ts.isIdentifier(expr.name) || expr.name.text !== "custom") return false;
  let target = expr.expression;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  const bi = ts.isIdentifier(target)
    ? lowerer.builtinImportOf(target)
    : ts.isPropertyAccessExpression(target) && !target.questionDotToken
      ? lowerer.builtinMemberOf(target)
      : null;
  return bi?.module === "util" && bi.member === member;
}

/** `inspect.custom` over node:util's inspect: a named import, `util.inspect`
 * or the CommonJS `util_1.inspect`. */
export function isInspectCustomAccess(lowerer: Lowerer, expr: ts.Expression): boolean {
  return isUtilFunctionCustomAccess(lowerer, expr, "inspect");
}

/** `promisify.custom` over node:util's promisify: a named import,
 * `util.promisify` or the CommonJS `util_1.promisify`. */
export function isPromisifyCustomAccess(lowerer: Lowerer, expr: ts.Expression): boolean {
  return isUtilFunctionCustomAccess(lowerer, expr, "promisify");
}

/** A key spelled directly as `Symbol.for(<constant>)`: the registry entry's
 * identity is its name, shared with every module-scope binding of it. */
function registeredSymbolKeyOf(lowerer: Lowerer, key: ts.Expression): ClassSymbolKey | null {
  let e = key;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const call = literalSymbolCallOf(lowerer, e);
  if (call === null || !call.registered) return null;
  return {
    identity: `registered:${call.description}`,
    fieldName: `${FIELD_PREFIX}Symbol(${call.description})`,
  };
}

/** The registry name a `registered:<name>` identity carries, or null. */
export function registeredSymbolDescriptionOf(identity: ClassSymbolIdentity): string | null {
  return typeof identity === "string" && identity.startsWith("registered:")
    ? identity.slice("registered:".length)
    : null;
}

/** The runtime value of a class symbol identity: the binding's symbol
 * global, or the registry entry a `registered:<name>` identity names (one
 * identity for every spelling). Null when neither applies. */
export function symbolIdentityValue(
  lowerer: Lowerer,
  identity: ClassSymbolIdentity,
  loc: SrcLoc,
): IrExpr | null {
  if (typeof identity !== "string") {
    const global = lowerer.globalsBySymbol.get(identity);
    return global === undefined
      ? null
      : { kind: "varRef", localId: global.id, type: global.type, loc };
  }
  const description = identity.startsWith("registered:")
    ? identity.slice("registered:".length)
    : null;
  if (description === null) return null;
  return {
    kind: "libCall",
    fn: "sym.for",
    args: [{ kind: "strLit", value: description, type: STRING, loc }],
    type: SYMBOL_T,
    loc,
  };
}

function staticTableEntryKeyOf(
  lowerer: Lowerer,
  initializer: ts.Expression,
  name: string,
  seen: Set<ts.Expression>,
): ClassSymbolKey | null {
  while (ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
  if (seen.has(initializer)) return null;
  seen.add(initializer);
  if (ts.isObjectLiteralExpression(initializer)) {
    for (const property of initializer.properties.nodes) {
      const propName = property.name;
      if (
        propName === undefined ||
        !ts.isIdentifier(propName) ||
        propName.text !== name ||
        (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))
      )
        continue;
      if (ts.isPropertyAssignment(property)) return classSymbolKeyOf(lowerer, property.initializer);
      let value =
        lowerer.checker.getShorthandAssignmentValueSymbol(property) ??
        lowerer.resolveValueSymbol(propName);
      if (value !== null && (value.flags & ts.SymbolFlags.Alias) !== 0)
        value = lowerer.checker.getAliasedSymbol(value);
      return value === null ? null : classSymbolKeyOfSymbol(lowerer, value);
    }
    return null;
  }
  if (ts.isCallExpression(initializer)) {
    const callee = initializer.expression;
    const objectAssign =
      ts.isPropertyAccessExpression(callee) &&
      !callee.questionDotToken &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "Object" &&
      ts.isIdentifier(callee.name) &&
      callee.name.text === "assign";
    if (!objectAssign) return null;
    // CopyDataProperties copies the symbol identities themselves, with
    // later sources winning. Scan in overwrite order so a redeclared name
    // resolves to the entry that the finished table actually holds.
    for (const source of [...initializer.arguments.nodes].reverse()) {
      const key = staticTableEntryKeyOf(lowerer, source, name, seen);
      if (key !== null) return key;
    }
    return null;
  }
  if (ts.isPropertyAccessExpression(initializer) && !initializer.questionDotToken) {
    const key = staticTableAccessKeyOf(lowerer, initializer, name, seen);
    if (key !== null) return key;
  }
  return null;
}

function staticTableInfoOf(lowerer: Lowerer, expr: ts.Expression): ClassInfo | null {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isIdentifier(expr)) return null;
  const symbol = lowerer.resolveValueSymbol(expr);
  if (symbol === null) return null;
  const registered = lowerer.classBySymbol.get(symbol);
  if (registered !== undefined) return registered;
  // Bundlers commonly spell an exported class as
  // `var C = class extends Base { ... }`. That variable symbol is not the
  // class expression's own symbol, but the single initializer still names
  // one exact class while the binding is never reassigned.
  const declaration = symbol.valueDeclaration;
  if (
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined &&
    ts.isClassExpression(declaration.initializer) &&
    !bindingWritten(lowerer, symbol, ts.getSourceFileOfNode(declaration))
  )
    return lowerer.lowerClassExpressionInfo(declaration.initializer);
  return null;
}

/** Whether one entry of the owner's static key table is written anywhere
 * in the program. The table is an ordinary mutable object, so a resolved
 * entry is a stable key only while no write can replace it. */
function staticTableEntryWritten(lowerer: Lowerer, owner: ClassInfo, keyName: string): boolean {
  let writes = owner.staticTableEntryWrites;
  if (writes === undefined) writes = owner.staticTableEntryWrites = new Map();
  const cached = writes.get(keyName);
  if (cached !== undefined) return cached;
  const written =
    owner.decl !== null &&
    tablePropertyWritten(
      lowerer,
      new Set(),
      keyName,
      ts.getSourceFileOfNode(owner.decl),
      owner.decl,
    );
  writes.set(keyName, written);
  return written;
}

/** `C.Symbol.Key` through a class static key table, resolved from the
 * table's syntax rather than the checker's property symbol. Bundled
 * JavaScript often types the Object.assign-built table as any; the table
 * entries are still the same stable module symbols. */
function staticTableAccessKeyOf(
  lowerer: Lowerer,
  key: ts.Expression,
  wanted: string | null = null,
  seen = new Set<ts.Expression>(),
): ClassSymbolKey | null {
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    key.questionDotToken ||
    !ts.isIdentifier(key.name) ||
    (wanted !== null && key.name.text !== wanted)
  )
    return null;
  let tableAccess: ts.Expression = key.expression;
  while (ts.isParenthesizedExpression(tableAccess)) tableAccess = tableAccess.expression;
  const keyName = key.name.text;
  if (
    !ts.isPropertyAccessExpression(tableAccess) ||
    tableAccess.questionDotToken ||
    !ts.isIdentifier(tableAccess.name) ||
    tableAccess.name.text !== "Symbol"
  )
    return null;
  const info = staticTableInfoOf(lowerer, tableAccess.expression);
  if (info === null) return null;
  for (let owner: ClassInfo | null = info; owner !== null; owner = owner.base) {
    const table = owner.staticFields.find(
      (field) => field.name === "Symbol" && field.initializer !== undefined,
    );
    if (table !== undefined) {
      if (staticTableEntryWritten(lowerer, owner, keyName)) return null;
      return staticTableEntryKeyOf(lowerer, table.initializer, keyName, seen);
    }
    // Reflected JavaScript classes keep public statics in the constructor's
    // property table rather than module storage. The member was omitted
    // from staticFields for that representation, but its initializer is
    // still the one static table the class evaluates once at definition.
    const runtimeTable = owner.runtimeStatics?.find(
      (member) =>
        ts.isPropertyDeclaration(member) &&
        ts.isIdentifier(member.name) &&
        member.name.text === "Symbol" &&
        member.initializer !== undefined,
    );
    if (
      runtimeTable !== undefined &&
      ts.isPropertyDeclaration(runtimeTable) &&
      runtimeTable.initializer !== undefined
    ) {
      if (staticTableEntryWritten(lowerer, owner, keyName)) return null;
      return staticTableEntryKeyOf(lowerer, runtimeTable.initializer, keyName, seen);
    }
  }
  return null;
}

export function classSymbolKeyOf(lowerer: Lowerer, key: ts.Expression): ClassSymbolKey | null {
  // util.inspect.custom is the registered Symbol.for(INSPECT_CUSTOM_DESCRIPTION),
  // one identity with the program's own Symbol.for calls of that name.
  if (isInspectCustomAccess(lowerer, key)) {
    let e = key;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const sym = lowerer.checker.getSymbolAtLocation((e as ts.PropertyAccessExpression).name);
    return sym ? symbolKeyOf(lowerer, sym, true, INSPECT_CUSTOM_DESCRIPTION) : null;
  }
  const wellKnown = wellKnownSymbolKeyOf(lowerer, key);
  if (wellKnown !== undefined) return wellKnown;
  const registered = registeredSymbolKeyOf(lowerer, key);
  if (registered !== null) return registered;
  const tableKey = staticTableAccessKeyOf(lowerer, key);
  if (tableKey !== null) return tableKey;
  if (
    !ts.isIdentifier(key) &&
    (!ts.isPropertyAccessExpression(key) || key.questionDotToken || !ts.isIdentifier(key.name))
  )
    return null;
  const id = ts.isPropertyAccessExpression(key) ? key.name : key;
  if (!ts.isIdentifier(id)) return null;
  let sym = lowerer.resolveValueSymbol(id);
  if (sym !== null && (sym.flags & ts.SymbolFlags.Alias) !== 0)
    sym = lowerer.checker.getAliasedSymbol(sym);
  const resolved = sym ? classSymbolKeyOfSymbol(lowerer, sym) : null;
  if (resolved) return resolved;
  const type = lowerer.typeOf(key);
  if (!(type.flags & (ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.ESSymbol))) return null;
  return null;
}

/** Well-known symbols a class field may be keyed by: those no protocol
 * consults on an instance, or whose protocol the lowering reads from the
 * field (Symbol.toStringTag, by the class string conversions). A field
 * keyed by any other well-known symbol (Symbol.iterator, toPrimitive,
 * hasInstance, ...) would be skipped by its protocol, so it keeps the
 * computed-key refusal. */
const FIELD_WELL_KNOWN_SYMBOLS: ReadonlySet<string> = new Set(["toStringTag"]);

/** The key of `Symbol.<name>` on the standard global: undefined when the
 * expression is not one, null when it is a well-known symbol a field may
 * not be keyed by. The identity is the lib's declaration of the property,
 * one symbol for every program reference. */
function wellKnownSymbolKeyOf(
  lowerer: Lowerer,
  key: ts.Expression,
): ClassSymbolKey | null | undefined {
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    key.questionDotToken ||
    !ts.isIdentifier(key.expression) ||
    !ts.isIdentifier(key.name) ||
    !lowerer.isStdlibGlobal(key.expression, "Symbol")
  )
    return undefined;
  const name = key.name.text;
  const sym = lowerer.checker.getSymbolAtLocation(key.name);
  if (!sym || !(lowerer.typeOf(key).flags & ts.TypeFlags.UniqueESSymbol)) return undefined;
  if (!FIELD_WELL_KNOWN_SYMBOLS.has(name)) return null;
  return { sym, identity: sym, fieldName: wellKnownSymbolFieldName(name) };
}

/** The layout name of a field keyed by the well-known `Symbol.<name>`: a
 * reserved symbol-field name, printed as Node spells the key. */
export function wellKnownSymbolFieldName(name: string): string {
  return `${FIELD_PREFIX}Symbol(Symbol.${name})`;
}

/** The well-known symbol a field name is keyed by (`toStringTag`), or null. */
export function wellKnownSymbolOfField(field: string): string | null {
  const match = /^%symbol:Symbol\(Symbol\.(\w+)\)$/.exec(field);
  return match === null ? null : match[1]!;
}

/** The layout name of a `Symbol.toStringTag` field. */
export const TO_STRING_TAG_FIELD = wellKnownSymbolFieldName("toStringTag");

/** A literal Symbol()/Symbol.for() initialized once at module scope. The
 * whole-file proof also covers var declarations emitted by bundlers. Keys
 * cannot be used before initialization: a computed class field evaluates
 * its key when the class is defined, even if no instance is constructed. */
export function classSymbolKeyOfSymbol(lowerer: Lowerer, sym: ts.Symbol): ClassSymbolKey | null {
  const cache = lowerer.classSymbolKeys;
  const cached = cache.get(sym);
  if (cached !== undefined) return cached;
  cache.set(sym, null);
  const decls = sym.declarations;
  const decl = sym.valueDeclaration;
  if (
    decls.length === 1 &&
    decl &&
    (ts.isPropertyAssignment(decl) || ts.isShorthandPropertyAssignment(decl))
  ) {
    const key =
      staticSymbolTableKeyOf(lowerer, sym, decl) ??
      (ts.isPropertyAssignment(decl) ? cjsTableSymbolKeyOf(lowerer, sym, decl) : null);
    if (key) cache.set(sym, key);
    return key;
  }
  if (decls.length !== 1 || !decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name))
    return null;
  const list = decl.parent;
  if (
    !ts.isVariableDeclarationList(list) ||
    !ts.isVariableStatement(list.parent) ||
    !ts.isSourceFile(list.parent.parent)
  )
    return null;
  const init = decl.initializer;
  if (init && (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init))) {
    const target = classSymbolKeyOf(lowerer, init);
    if (!target || bindingWritten(lowerer, sym, ts.getSourceFileOfNode(decl))) return null;
    const preceding = list.declarations.nodes.slice(0, list.declarations.nodes.indexOf(decl));
    if (
      bindingEarlyUse7(
        lowerer.program,
        ts.getSourceFileOfNode(decl),
        ts.getSourceFileOfNode(decl).statements.nodes.indexOf(list.parent),
        decl,
        preceding,
      ) !== null
    )
      return null;
    const alias = { ...target, sym };
    cache.set(sym, alias);
    return alias;
  }
  const call = init ? literalSymbolCallOf(lowerer, init) : null;
  if (!call) return null;
  const { registered, description } = call;
  // Ordinary Symbol() is a fresh identity per evaluation, so only the
  // module-scope declaration above can name one fixed layout slot.
  const sf = ts.getSourceFileOfNode(decl);
  if (bindingWritten(lowerer, sym, sf)) return null;
  const preceding = list.declarations.nodes.slice(0, list.declarations.nodes.indexOf(decl));
  // Creating a function value does not execute its body. The general
  // require-publication analysis conservatively enters those bodies, but a
  // prefix containing only imports and function definitions cannot call
  // them before this key initializes. Cyclic module reads are checked by
  // preflight independently.
  const inertInitializer = (declaration: ts.VariableDeclaration): boolean => {
    const init = declaration.initializer;
    return (
      ts.isIdentifier(declaration.name) &&
      init !== undefined &&
      (ts.isArrowFunction(init) ||
        ts.isFunctionExpression(init) ||
        ts.isStringLiteralLike(init) ||
        ts.isNumericLiteral(init) ||
        init.kind === ts.SyntaxKind.TrueKeyword ||
        init.kind === ts.SyntaxKind.FalseKeyword ||
        init.kind === ts.SyntaxKind.NullKeyword)
    );
  };
  const prefixIsInert =
    sf.statements.nodes
      .slice(0, sf.statements.nodes.indexOf(list.parent))
      .every(
        (statement) =>
          ts.isImportDeclaration(statement) ||
          ts.isFunctionDeclaration(statement) ||
          (ts.isVariableStatement(statement) &&
            statement.declarationList.declarations.nodes.every(inertInitializer)),
      ) && preceding.every(inertInitializer);
  if (
    !prefixIsInert &&
    bindingEarlyUse7(
      lowerer.program,
      sf,
      sf.statements.nodes.indexOf(list.parent),
      decl,
      preceding,
    ) !== null
  )
    return null;
  const key = symbolKeyOf(lowerer, sym, registered, description);
  cache.set(sym, key);
  return key;
}

function symbolKeyOf(
  lowerer: Lowerer,
  sym: ts.Symbol,
  registered: boolean,
  description: string,
  table = false,
): ClassSymbolKey {
  // A registry name denotes one symbol even when several source bindings
  // initialize it. Intern those names into a representative checker symbol;
  // the layout table then has one identity-keyed domain for both forms.
  // A registry name denotes one symbol for the whole process, whichever
  // binding (or inline spelling) names it.
  const identity: ClassSymbolIdentity = registered ? `registered:${description}` : sym;
  if (registered && !lowerer.registeredClassSymbols.has(description))
    lowerer.registeredClassSymbols.set(description, sym);
  // Distinct identities can share a description (undici's core and mock
  // key tables both hold a `Symbol('close')`, and MockClient inherits one
  // and declares the other). A key-table key whose description an earlier
  // identity already holds takes an ordinal that keeps its slot apart; the
  // printable name drops it. Const keys keep their plain names.
  let identities = lowerer.symbolFieldIdentities.get(description);
  if (!identities) lowerer.symbolFieldIdentities.set(description, (identities = []));
  let ordinal = identities.indexOf(identity);
  if (ordinal < 0) ordinal = identities.push(identity) - 1;
  // Two ordinary `Symbol()` calls may share a description and are still
  // two symbols, so the description alone cannot name their slots: the
  // tag of the declaring `const` keeps each identity's slot its own, which
  // is what a subclass keyed by the other symbol reads. Registered
  // (`Symbol.for`) symbols keep the plain description: they intern one
  // identity per name, and a field name keyed by the description is exact
  // for them. The tag is the identity's structural position (its file and
  // declaration, relative to the entry), so it does not depend on lowering
  // order or on where the checkout lives.
  const identityDecl =
    typeof identity === "string"
      ? undefined
      : (identity.valueDeclaration ?? identity.declarations?.[0]);
  const identityTag =
    registered || identityDecl === undefined ? "" : `%${positionTag(lowerer, identityDecl)}`;
  return {
    sym,
    identity,
    // Symbol slots are not string properties. The reserved prefix keeps
    // them out of the native class's string-keyed dynamic view, including
    // Object.keys/JSON serialization and string-property writeback.
    fieldName: `${FIELD_PREFIX}${table && ordinal > 0 ? `${ordinal}:` : ""}Symbol(${description})${identityTag}`,
  };
}

/** The receiver of a `.<name>` or `["<name>"]` access, or null. */
function staticMemberReceiverOf(expr: ts.Expression, name: string): ts.Expression | null {
  expr = withoutParentheses(expr);
  if (
    ts.isPropertyAccessExpression(expr) &&
    !expr.questionDotToken &&
    ts.isIdentifier(expr.name) &&
    expr.name.text === name
  )
    return expr.expression;
  if (
    ts.isElementAccessExpression(expr) &&
    !expr.questionDotToken &&
    ts.isStringLiteralLike(expr.argumentExpression) &&
    expr.argumentExpression.text === name
  )
    return expr.expression;
  return null;
}

/** Whether the expression names this class, following const-like aliases
 * conservatively. Class expressions in bundled JavaScript often bind through
 * `var C = class ...`; a reassigned alias still counts as a possible class
 * reference because the scan's job is to reject unstable keys, not to prove
 * which assignment executed. */
function expressionNamesClass(
  lowerer: Lowerer,
  expr: ts.Expression,
  classNode: ts.ClassLikeDeclaration,
  seen = new Set<ts.Symbol>(),
): boolean {
  expr = withoutParentheses(expr);
  if (!ts.isIdentifier(expr)) return false;
  let sym = lowerer.resolveValueSymbol(expr);
  if (sym !== null && (sym.flags & ts.SymbolFlags.Alias) !== 0)
    sym = lowerer.checker.getAliasedSymbol(sym);
  if (sym === null || seen.has(sym)) return false;
  seen.add(sym);
  if (sym.declarations?.includes(classNode)) return true;
  const declaration = sym.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined
  )
    return false;
  return (
    declaration.initializer === classNode ||
    expressionNamesClass(lowerer, declaration.initializer, classNode, seen)
  );
}

/** Whether the expression names this class or one of its subclasses. Static
 * entry writes through a subclass reach the base's inherited table object. */
function expressionNamesClassOrSubclass(
  lowerer: Lowerer,
  expr: ts.Expression,
  classNode: ts.ClassLikeDeclaration,
  seen = new Set<ts.Symbol>(),
): boolean {
  if (expressionNamesClass(lowerer, expr, classNode)) return true;
  expr = withoutParentheses(expr);
  const info = staticTableInfoOf(lowerer, expr);
  for (let current: ClassInfo | null = info; current !== null; current = current.base) {
    if (current.decl === classNode) return true;
  }
  if (!ts.isIdentifier(expr)) return false;
  let sym = lowerer.resolveValueSymbol(expr);
  if (sym !== null && (sym.flags & ts.SymbolFlags.Alias) !== 0)
    sym = lowerer.checker.getAliasedSymbol(sym);
  if (sym === null || seen.has(sym)) return false;
  seen.add(sym);
  const declaration = sym.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined
  )
    return false;
  return expressionNamesClassOrSubclass(lowerer, declaration.initializer, classNode, seen);
}

/** Whether the expression names the class's static `Symbol` table, following
 * local table aliases (`const S = C.Symbol`) through their initializers.
 * `includeSubclasses` is for operations on the table object itself: reading
 * the inherited static through a subclass yields the same object, while a
 * whole-table write through that subclass would shadow it instead. */
function expressionNamesStaticTable(
  lowerer: Lowerer,
  expr: ts.Expression,
  classNode: ts.ClassLikeDeclaration,
  includeSubclasses = false,
  seen = new Set<ts.Symbol>(),
): boolean {
  expr = withoutParentheses(expr);
  const receiver = staticMemberReceiverOf(expr, "Symbol");
  if (
    receiver !== null &&
    (expressionNamesClass(lowerer, receiver, classNode) ||
      (includeSubclasses && expressionNamesClassOrSubclass(lowerer, receiver, classNode)))
  )
    return true;
  if (!ts.isIdentifier(expr)) return false;
  let sym = lowerer.resolveValueSymbol(expr);
  if (sym !== null && (sym.flags & ts.SymbolFlags.Alias) !== 0)
    sym = lowerer.checker.getAliasedSymbol(sym);
  if (sym === null || seen.has(sym)) return false;
  seen.add(sym);
  const declaration = sym.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined
  )
    return false;
  return expressionNamesStaticTable(
    lowerer,
    declaration.initializer,
    classNode,
    includeSubclasses,
    seen,
  );
}

/** Whether a write target mutates this class's static key table, either by
 * replacing the whole table or by assigning one entry through the table or a
 * local alias of it. */
function staticTableMutationTarget(
  lowerer: Lowerer,
  target: ts.Node,
  classNode: ts.ClassLikeDeclaration,
  name: string,
): boolean {
  if (!ts.isExpression(target)) return false;
  const expression: ts.Expression = withoutParentheses(target);
  const tableReceiver = staticMemberReceiverOf(expression, "Symbol");
  if (tableReceiver !== null && expressionNamesClass(lowerer, tableReceiver, classNode))
    return true;
  if (
    ts.isPropertyAccessExpression(expression) &&
    !expression.questionDotToken &&
    ts.isIdentifier(expression.name) &&
    expression.name.text === name
  )
    return expressionNamesStaticTable(lowerer, expression.expression, classNode, true);
  if (
    !ts.isElementAccessExpression(expression) ||
    expression.questionDotToken ||
    !expressionNamesStaticTable(lowerer, expression.expression, classNode, true)
  )
    return false;
  // A computed table write can replace any entry; only a different string
  // literal is known not to replace this one.
  return (
    !ts.isStringLiteralLike(expression.argumentExpression) ||
    expression.argumentExpression.text === name
  );
}

/** Whether one Object.assign source can copy this entry name into its target.
 * A literal without the entry cannot; any opaque or spread source can. */
function objectAssignSourceMayWriteEntry(source: ts.Expression, name: string): boolean {
  source = withoutParentheses(source);
  if (!ts.isObjectLiteralExpression(source)) return true;
  for (const property of source.properties.nodes) {
    if (ts.isSpreadAssignment(property) || property.name === undefined) return true;
    const propName = property.name;
    if (ts.isComputedPropertyName(propName)) return true;
    if ((ts.isIdentifier(propName) || ts.isStringLiteralLike(propName)) && propName.text === name)
      return true;
  }
  return false;
}

/** Whether a call is `Object.assign` into this class's static key table and
 * one of its sources can replace this entry. */
function objectAssignMutatesStaticTable(
  lowerer: Lowerer,
  node: ts.CallExpression,
  classNode: ts.ClassLikeDeclaration,
  name: string,
): boolean {
  const callee = withoutParentheses(node.expression);
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.questionDotToken ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "Object" ||
    !ts.isIdentifier(callee.name) ||
    callee.name.text !== "assign"
  )
    return false;
  const args = node.arguments.nodes;
  if (args.length < 2) return false;
  if (!expressionNamesStaticTable(lowerer, args[0]!, classNode, true)) return false;
  return args.slice(1).some((source) => objectAssignSourceMayWriteEntry(source, name));
}

/** A symbol-valued member of a class static key table (`static Symbol = {
 * Columns: TableColumns }`). Bundled libraries use these tables to namespace
 * their stable module symbols; the table object is conventionally immutable.
 * Resolve only members whose initializer itself resolves to a stable symbol
 * key, and keep the property symbol as the reference while retaining the
 * target identity, so the table entry aliases the same layout slot. */
function staticSymbolTableKeyOf(
  lowerer: Lowerer,
  sym: ts.Symbol,
  decl: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
): ClassSymbolKey | null {
  const table = decl.parent;
  if (!ts.isObjectLiteralExpression(table)) return null;
  let field = table.parent;
  // Bundled tables are often merged rather than written as one literal:
  // `static Symbol = Object.assign({}, Base.Symbol, { Key })`. The literal's
  // symbol values copy by identity into the fresh table, so its entries are
  // exactly as stable as the direct-literal form.
  if (ts.isCallExpression(field)) {
    const callee = field.expression;
    const objectAssign =
      ts.isPropertyAccessExpression(callee) &&
      !callee.questionDotToken &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "Object" &&
      ts.isIdentifier(callee.name) &&
      callee.name.text === "assign";
    if (!objectAssign || !field.arguments.nodes.includes(table)) return null;
    field = field.parent;
  }
  if (
    !ts.isPropertyDeclaration(field) ||
    (field.initializer !== table &&
      !(field.initializer && ts.isCallExpression(field.initializer))) ||
    !ts.isIdentifier(field.name) ||
    field.name.text !== "Symbol" ||
    !ts.getModifiers(field)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
  )
    return null;
  if (!ts.isIdentifier(decl.name) || !ts.isClassLikeDeclaration(field.parent)) return null;
  const tableSymbols = new Set([sym]);
  const canonical = lowerer.checker.getSymbolAtLocation(decl.name);
  if (canonical !== undefined) tableSymbols.add(canonical);
  if (
    tablePropertyWritten(
      lowerer,
      tableSymbols,
      decl.name.text,
      ts.getSourceFileOfNode(decl),
      field.parent,
    )
  )
    return null;
  const target = ts.isPropertyAssignment(decl)
    ? classSymbolKeyOf(lowerer, decl.initializer)
    : (() => {
        let value =
          lowerer.checker.getShorthandAssignmentValueSymbol(decl) ??
          lowerer.resolveValueSymbol(decl.name);
        if (value !== null && (value.flags & ts.SymbolFlags.Alias) !== 0)
          value = lowerer.checker.getAliasedSymbol(value);
        return value === null ? null : classSymbolKeyOfSymbol(lowerer, value);
      })();
  if (!target) return null;
  return { ...target, sym };
}

/** `Symbol(<constant>)` or `Symbol.for(<constant>)` on the standard global. */
function literalSymbolCallOf(
  lowerer: Lowerer,
  init: ts.Expression,
): { registered: boolean; description: string } | null {
  if (!ts.isCallExpression(init) || init.questionDotToken) return null;
  const callee = init.expression;
  const registered =
    ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && callee.name.text === "for";
  const root = registered ? callee.expression : callee;
  if (!ts.isIdentifier(root) || !lowerer.isStdlibGlobal(root, "Symbol")) return null;
  const arg =
    init.arguments.nodes.length === 0
      ? null
      : init.arguments.nodes.length === 1
        ? init.arguments.nodes[0]!
        : undefined;
  if (arg === undefined || (registered && arg === null)) return null;
  const description = arg === null ? "" : constantSymbolDescription(lowerer, arg);
  return description === null ? null : { registered, description };
}

/** A key table property: `kX: Symbol('x')` in a JS module's effective
 * top-level `module.exports = { ... }` literal (undici's core/symbols.js).
 * The module evaluates once, so the property names one symbol identity for
 * every requirer, as a module-scope const does. Requirers can observe the
 * table only after its assignment completes, provided nothing before it
 * can run code (a require there could close a cycle and publish the
 * initial empty exports object instead). Any write to the property, or
 * replacement through `exports`/`module.exports`, keeps it unstable. */
function cjsTableSymbolKeyOf(
  lowerer: Lowerer,
  sym: ts.Symbol,
  decl: ts.PropertyAssignment,
): ClassSymbolKey | null {
  const table = decl.parent;
  if (!ts.isObjectLiteralExpression(table) || !ts.isIdentifier(decl.name)) return null;
  const assign = table.parent;
  if (
    !ts.isBinaryExpression(assign) ||
    assign.right !== table ||
    !isCjsExportTableLiteral(table) ||
    !ts.isExpressionStatement(assign.parent)
  )
    return null;
  const stmt = assign.parent;
  const sf = ts.getSourceFileOfNode(stmt);
  if (cjsExportDiscardReason(stmt) !== null) return null;
  const call = literalSymbolCallOf(lowerer, decl.initializer);
  if (!call) return null;
  const inert = (expr: ts.Expression | undefined): boolean => {
    if (!expr) return true;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    return (
      ts.isIdentifier(expr) ||
      ts.isArrowFunction(expr) ||
      ts.isFunctionExpression(expr) ||
      ts.isStringLiteralLike(expr) ||
      ts.isNumericLiteral(expr) ||
      expr.kind === ts.SyntaxKind.TrueKeyword ||
      expr.kind === ts.SyntaxKind.FalseKeyword ||
      expr.kind === ts.SyntaxKind.NullKeyword ||
      literalSymbolCallOf(lowerer, expr) !== null
    );
  };
  const statements = sf.statements.nodes;
  const prefixInert = statements
    .slice(0, statements.indexOf(stmt))
    .every(
      (statement) =>
        (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) ||
        ts.isFunctionDeclaration(statement) ||
        (ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.nodes.every(
            (d) => ts.isIdentifier(d.name) && inert(d.initializer),
          )),
    );
  if (!prefixInert) return null;
  for (const property of table.properties.nodes) {
    if (property === decl) break;
    if (ts.isShorthandPropertyAssignment(property)) continue;
    if (
      !ts.isPropertyAssignment(property) ||
      ts.isComputedPropertyName(property.name) ||
      !inert(property.initializer)
    )
      return null;
  }
  // Requirers can reach the property through a checker-synthesized symbol
  // (the export= type's member); the declaration's own symbol is the one
  // identity every requirer and the table's export global share.
  const canonical = lowerer.checker.getSymbolAtLocation(decl.name) ?? sym;
  if (tablePropertyWritten(lowerer, new Set([sym, canonical]), decl.name.text, sf)) return null;
  return { ...symbolKeyOf(lowerer, canonical, call.registered, call.description, true), sym };
}

function tablePropertyWritten(
  lowerer: Lowerer,
  symbols: ReadonlySet<ts.Symbol>,
  name: string,
  home: ts.SourceFile,
  classTable?: ts.ClassLikeDeclaration,
): boolean {
  let written = false;
  const targets = (node: ts.Node): boolean => {
    if (classTable !== undefined && staticTableMutationTarget(lowerer, node, classTable, name))
      return true;
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text !== name) return false;
      const recv = node.expression;
      if (
        ts.getSourceFileOfNode(node) === home &&
        ((ts.isIdentifier(recv) && recv.text === "exports") || isModuleExportsAccess(recv))
      )
        return true;
      const target = lowerer.checker.getSymbolAtLocation(node.name);
      return target !== undefined && symbols.has(target);
    }
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      if (!ts.isStringLiteralLike(key) || key.text !== name) return false;
      const target = lowerer.checker.getSymbolAtLocation(node);
      return target !== undefined && symbols.has(target);
    }
    return false;
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (written) break;
    if (
      !ts.sourceTextIncludes(sf, name) &&
      (classTable === undefined || !ts.sourceTextIncludes(sf, "Symbol"))
    )
      continue;
    ts.walkPreorder(sf, (node) => {
      if (written) return "stop";
      if (
        classTable !== undefined &&
        ts.isCallExpression(node) &&
        objectAssignMutatesStaticTable(lowerer, node, classTable, name)
      ) {
        written = true;
        return "stop";
      }
      let target: ts.Node | undefined;
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        target = node.left;
      else if (ts.isDeleteExpression(node)) target = node.expression;
      else if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)
      )
        target = node.operand;
      if (target && targets(target)) {
        written = true;
        return "stop";
      }
      return undefined;
    });
  }
  return written;
}

function bindingWritten(lowerer: Lowerer, sym: ts.Symbol, sf: ts.SourceFile): boolean {
  let written = false;
  const scanTarget = (target: ts.Node): void => {
    ts.walkPreorder(target, (node) => {
      // Assignment to obj[key] changes the property, never the key's
      // binding. The same applies to these leaves in destructuring.
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return "skip";
      if (!ts.isIdentifier(node) || node.text !== ts.symbolName(sym)) return;
      const targetSym = ts.isShorthandPropertyAssignment(node.parent)
        ? lowerer.checker.getShorthandAssignmentValueSymbol(node.parent)
        : lowerer.checker.getSymbolAtLocation(node);
      if (targetSym === sym) {
        written = true;
        return "stop";
      }
    });
  };
  ts.walkPreorder(sf, (node) => {
    if (written) return "stop";
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      scanTarget(node.left);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      scanTarget(node.operand);
    } else if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      scanTarget(node.initializer);
    }
  });
  return written;
}

/** The layout type of a symbol-keyed field read through a CommonJS
 * key-table key (`this[kCount]` with `kCount` from a `module.exports = {
 * kCount: Symbol('count') }` table), or null. The checker types such keys
 * as plain `symbol`, so it answers the read with the union of every
 * symbol-keyed property of the class; the field's own type is the read's
 * type. Keys declared as consts keep their unique-symbol checker types. */
export function tableKeyFieldType(
  lowerer: Lowerer,
  node: ts.ElementAccessExpression,
): IrType | null {
  const key = node.argumentExpression;
  if (!ts.isIdentifier(key) && !ts.isPropertyAccessExpression(key)) return null;
  const keyType = lowerer.checker.getTypeAtLocation(key);
  if (!(keyType.flags & ts.TypeFlags.ESSymbol) || keyType.flags & ts.TypeFlags.UniqueESSymbol)
    return null;
  const resolved = classSymbolKeyOf(lowerer, key);
  if (!resolved) return null;
  const decl =
    typeof resolved.identity === "string" ? undefined : resolved.identity.valueDeclaration;
  if (!decl || !ts.isPropertyAssignment(decl)) return null;
  const receiver = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(node.expression));
  if (receiver?.kind !== "object") return null;
  const info = lowerer.classes.get(receiver.className);
  const field = info?.symbolFields?.get(resolved.identity);
  return field === undefined ? null : (info!.fields.get(field) ?? null);
}
