import * as ts from "../ts7/adapter.js";
import {
  bindingEarlyUse7,
  cjsExportDiscardReason,
  isCjsExportTableLiteral,
  isModuleExportsAccess,
} from "../program.js";
import { cycleEarlyClassSymbols } from "../program.js";
import type { ClassInfo } from "./lower-classes.js";
import type { Lowerer } from "./lowerer.js";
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

/** Whether `expr` is a pure, side-effect-free reference to a class binding
 * (a direct class identifier, a `const` alias of one, or a namespace-qualified
 * class identifier). Calls, getters, comma expressions, and mutable bindings
 * return false so folding never drops receiver side effects. */
/** The purity of the const-alias chain that starts at one alias, by the alias
 * symbol. Keys that spell the same class through an alias share the chain — the
 * Drizzle idiom reads one table through `Table`, `Sub` and a `const` of either —
 * so each alias is walked once: N keys over a chain of N aliases cost N steps
 * rather than N². A cycle in the chain can only answer false (no class sits at
 * its end), so a cycle-broken answer is a fact about the alias too. */
const pureClassReceiverAliases = new WeakMap<ts.Symbol, boolean>();

function isPureClassReceiver(
  lowerer: Lowerer,
  expr: ts.Expression,
  seen = new Set<ts.Symbol>(),
): boolean {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (ts.isIdentifier(expr)) {
    const sym = lowerer.resolveValueSymbol(expr);
    if (sym === null || seen.has(sym)) return false;
    const cached = pureClassReceiverAliases.get(sym);
    if (cached !== undefined) return cached;
    seen.add(sym);
    const decl = sym.valueDeclaration;
    let answer = false;
    if (decl !== undefined) {
      if (ts.isClassDeclaration(decl)) answer = true;
      else if (
        ts.isVariableDeclaration(decl) &&
        decl.initializer !== undefined &&
        ts.isVariableDeclarationList(decl.parent) &&
        (decl.parent.flags & ts.NodeFlags.Const) !== 0
      ) {
        let init: ts.Expression = decl.initializer;
        while (ts.isParenthesizedExpression(init)) init = init.expression;
        answer = ts.isClassExpression(init) || isPureClassReceiver(lowerer, init, seen);
      }
    }
    pureClassReceiverAliases.set(sym, answer);
    return answer;
  }
  if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken && ts.isIdentifier(expr.name)) {
    let base: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(base)) base = base.expression;
    if (!ts.isIdentifier(base)) return false;
    const baseSym = lowerer.resolveValueSymbol(base);
    if (
      baseSym === null ||
      !(baseSym.flags & (ts.SymbolFlags.NamespaceModule | ts.SymbolFlags.ValueModule))
    )
      return false;
    const memberSym = lowerer.resolveValueSymbol(expr.name);
    return (
      memberSym?.valueDeclaration !== undefined && ts.isClassDeclaration(memberSym.valueDeclaration)
    );
  }
  return false;
}

/** The receiver checks the static-table fold ran since the last read. A table
 * whose own answer is already cached as mutable is not walked again, so K keys
 * on one mutated table cost no receiver walks at all. A scaling test reads
 * this. */
let staticTableReceiverChecks = 0;

/** The receiver checks the static-table fold ran since the last read. */
export function takeStaticTableReceiverChecks(): number {
  const count = staticTableReceiverChecks;
  staticTableReceiverChecks = 0;
  return count;
}

/** Whether `key.expression` is a pure static-table access (`Table.Symbol`,
 * `Sub.Symbol`, `ns.Table.Symbol`) targeting `tableMemberSym` with no
 * effectful receiver (`getTable().Symbol.Name`, `(bump(), Table).Symbol.Name`). */
function isPureStaticTableReceiver(
  lowerer: Lowerer,
  expr: ts.Expression,
  tableMemberSym: ts.Symbol,
): boolean {
  staticTableReceiverChecks++;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isPropertyAccessExpression(expr) || expr.questionDotToken || !ts.isIdentifier(expr.name))
    return false;
  if (lowerer.checker.getSymbolAtLocation(expr.name) !== tableMemberSym) return false;
  return isPureClassReceiver(lowerer, expr.expression);
}

/** Immutable static symbol tables (`class Table { static readonly Symbol =
 * { Name: Symbol.for("drizzle:Name") } }`), the Drizzle idiom: the spelling
 * `Table.Symbol.Name` (and a subclass's inherited `PgTable.Symbol.Name`)
 * names the registry entry the table holds. The checker resolves the member
 * to the table literal's property, so the identity is the same registered
 * symbol a direct `Symbol.for(...)` key names. Soundness rests on a
 * whole-program census: the table must be readonly, its literal must be
 * plain properties, the key's receiver must be pure (so folding never drops
 * side effects), and no assignment, delete, bracket read, reuse or escape of
 * the table may exist anywhere (a mutated or observed table stays dynamic). */
/** Whether every entry of a static symbol table is a plain property assignment
 * with a fixed key: the whole-table requirement a computed key's fold rests on
 * (a spread, a shorthand or a computed key could put something else in the
 * table). Every key a program reads off one table asks this of the same
 * entries, so the answer is worked out once per table literal: a table of M
 * entries read by K keys cost K × M entries before, and costs M. */
function plainStaticTableEntries(table: ts.ObjectLiteralExpression): boolean {
  const cached = plainStaticTableTables.get(table);
  if (cached !== undefined) return cached;
  let plain = true;
  for (const entry of table.properties.nodes) {
    staticTableEntryScans++;
    if (!ts.isPropertyAssignment(entry) || ts.isComputedPropertyName(entry.name)) {
      plain = false;
      break;
    }
  }
  plainStaticTableTables.set(table, plain);
  return plain;
}

/** Whole-program answers about a table literal, by the literal: the table graph
 * does not change while lowering, and the nodes belong to one program. */
const plainStaticTableTables = new WeakMap<ts.ObjectLiteralExpression, boolean>();

/** The table entries the static-table checks have inspected since the last
 * read. A program of K computed keys on one table of M entries inspects M
 * entries, not K × M. A scaling test reads this count instead of timing the
 * compile. */
let staticTableEntryScans = 0;

/** The table entries the static-table checks inspected since the last read. */
export function takeStaticTableEntryScans(): number {
  const count = staticTableEntryScans;
  staticTableEntryScans = 0;
  return count;
}

function staticTableSymbolKeyOf(lowerer: Lowerer, key: ts.Expression): ClassSymbolKey | null {
  if (!ts.isPropertyAccessExpression(key) || key.questionDotToken) return null;
  if (!ts.isIdentifier(key.name)) return null;
  const propSym = lowerer.checker.getSymbolAtLocation(key.name);
  if (propSym === undefined) return null;
  const property = propSym.valueDeclaration;
  if (
    property === undefined ||
    !ts.isPropertyAssignment(property) ||
    !ts.isIdentifier(property.name) ||
    property.initializer === undefined
  )
    return null;
  const table = property.parent;
  if (!ts.isObjectLiteralExpression(table)) return null;
  const member = table.parent;
  if (!ts.isPropertyDeclaration(member) || member.initializer !== table) return null;
  if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) return null;
  const modifiers = ts.getModifiers(member) ?? [];
  if (!modifiers.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) return null;
  if (!modifiers.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)) return null;
  const decl = member.parent;
  if (!ts.isClassLikeDeclaration(decl)) return null;
  // The queried member must be a plain literal Symbol registry call, and the
  // whole table must be literal properties (a spread could override it).
  if (!plainStaticTableEntries(table)) return null;
  const call = literalSymbolCallOf(lowerer, property.initializer);
  if (call === null || !call.registered) return null;
  const tableMemberSym = ts.isIdentifier(member.name)
    ? (lowerer.checker.getSymbolAtLocation(member.name) ?? null)
    : null;
  if (tableMemberSym === null) return null;
  /* The table's own answer comes first: it is cached per table, and a table the
   * program mutates cannot fold whatever the receiver is, so the receiver walk
   * is skipped for every later key. */
  const immutable = tableImmutability(
    lowerer,
    tableMemberSym,
    decl.name !== undefined ? (lowerer.checker.getSymbolAtLocation(decl.name) ?? null) : null,
  );
  if (!immutable) return null;
  if (!isPureStaticTableReceiver(lowerer, key.expression, tableMemberSym)) return null;
  // The fold replaces a READ of the class binding (`Table.Symbol.Name`): a
  // cyclic program's TDZ check for that class still has to run at the class
  // statement, so the class symbol is recorded for the cycle census, which
  // cannot see it through a registry string.
  const classSym =
    decl.name !== undefined ? (lowerer.checker.getSymbolAtLocation(decl.name) ?? null) : null;
  if (classSym !== null) {
    if (classBindingReadEarly(lowerer, classSym)) return null;
    // The receiver may be a SUBCLASS: `Sub.Symbol.Name` reads an inherited
    // static table but evaluates the subclass binding, and a cyclic program
    // can read Sub before its declaration runs. The folded key replaces that
    // read, so the receiver's own class must be checkable too.
    const receiverExpr = (key as ts.PropertyAccessExpression).expression;
    const receiverClassExpr = ts.isPropertyAccessExpression(receiverExpr)
      ? receiverExpr.expression
      : receiverExpr;
    // `Sub` names the class binding directly; a namespace-qualified spelling
    // (`ns.Sub`, at any depth) reads the same binding through the module
    // namespace, and its member's symbol is that class's, so both resolve to
    // the receiver the fold replaces.
    const receiverSym = ts.isIdentifier(receiverClassExpr)
      ? lowerer.resolveValueSymbol(receiverClassExpr)
      : ts.isPropertyAccessExpression(receiverClassExpr) &&
          !receiverClassExpr.questionDotToken &&
          ts.isIdentifier(receiverClassExpr.name)
        ? lowerer.resolveValueSymbol(receiverClassExpr.name)
        : null;
    if (
      receiverSym !== null &&
      receiverSym !== classSym &&
      classBindingReadEarly(lowerer, receiverSym)
    )
      return null;
  }
  return {
    identity: `registered:${call.description}`,
    fieldName: `${FIELD_PREFIX}Symbol(${call.description})`,
  };
}

/** One pass over the implementation files, shared by every static-table
 * immutability proof. The per-table version walked every AST and ran checker
 * queries per node, so a program with t tables paid t full passes; the index
 * records only what a proof asks about, keyed by the symbol it concerns, so a
 * table answers from lists the size of its own uses. */
export interface StaticTableFacts {
  /** Dot member reads, by the symbol the access names; `through` says the
   * read continues into a member (`T.Symbol.x`), which is a use, not an
   * escape. */
  readonly propUses: Map<ts.Symbol, { node: ts.PropertyAccessExpression; through: boolean }[]>;
  /** Symbols written through a dot member: `T.x = …`, `delete T.x`, `T.x++`. */
  readonly propWrites: Set<ts.Symbol>;
  /** Bracket accesses, with the symbols they involve. */
  readonly elementAccesses: {
    node: ts.ElementAccessExpression;
    targetSym: ts.Symbol | undefined;
    objectSym: ts.Symbol | undefined;
  }[];
  /** `Object.assign/defineProperty/defineProperties`, `Reflect.set/defineProperty`. */
  readonly mutators: { node: ts.CallExpression; root: "Object" | "Reflect"; name: string }[];
  /** Class-value identifiers whose use hands the constructor to other code. */
  readonly escapedClasses: Set<ts.Symbol>;
  /** The table-property lookup, memoised per expression and member name. */
  readonly tablePropByName: WeakMap<ts.Expression, Map<string, ts.Symbol | null>>;
}

function unwrapTarget(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isAssertionExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  )
    expr = expr.expression;
  return expr;
}

function isWriteTargetNode(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    parent !== undefined &&
    ((ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      (ts.isPrefixUnaryExpression(parent) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
      (ts.isPostfixUnaryExpression(parent) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
      (ts.isDeleteExpression(parent) && parent.expression === node))
  );
}

/** Whether `node`'s use of a class value hands the constructor to code the
 * program does not control (`register(Table)`, an argument, an alias): the
 * contexts that cannot do that keep the proof sound (heritage, `new`,
 * `instanceof`, a static member read, a type position). */
function classValueEscapes(node: ts.Expression): boolean {
  const parent = node.parent;
  if (parent === undefined) return true;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isExportSpecifier(parent))
    return false;
  if (ts.isClassLikeDeclaration(parent) && parent.name === node) return false;
  if (ts.isPropertyAccessExpression(parent)) {
    if (parent.expression === node) return false;
    if (parent.name === node) return classValueEscapes(parent);
    return false;
  }
  if (ts.isNewExpression(parent)) return parent.expression !== node;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
  )
    return parent.right !== node;
  if (ts.isExpressionWithTypeArguments(parent) || ts.isTypeReferenceNode(parent)) return false;
  if (ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) return false;
  return true;
}

/** The source nodes the static-table index walked since the last read. The
 * index is one pass over the program's own sources however many tables the
 * program has; a per-table rescan made N tables cost N passes. A scaling test
 * reads this count instead of timing the compile. */
let staticTableIndexNodes = 0;

/** The nodes the static-table index walked since the last read. */
export function takeStaticTableIndexNodes(): number {
  const count = staticTableIndexNodes;
  staticTableIndexNodes = 0;
  return count;
}

function tableFacts(lowerer: Lowerer): StaticTableFacts {
  const cached = lowerer.staticTableFacts;
  if (cached !== undefined) return cached;
  const facts: StaticTableFacts = {
    propUses: new Map(),
    propWrites: new Set(),
    elementAccesses: [],
    mutators: [],
    escapedClasses: new Set(),
    tablePropByName: new WeakMap(),
  };
  const symbolOf = (node: ts.Node): ts.Symbol | undefined =>
    lowerer.checker.getSymbolAtLocation(node);
  const mutatorCallMember = (
    callee: ts.Expression,
  ): { root: "Object" | "Reflect"; name: string } | null => {
    let name: string | null = null;
    let base: ts.Expression | null = null;
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
      name = callee.name.text;
      base = callee.expression;
    } else if (
      ts.isElementAccessExpression(callee) &&
      !callee.questionDotToken &&
      ts.isStringLiteralLike(callee.argumentExpression)
    ) {
      name = callee.argumentExpression.text;
      base = callee.expression;
    }
    if (name === null || base === null) return null;
    base = unwrapTarget(base);
    if (!ts.isIdentifier(base)) return null;
    if (
      (name === "assign" || name === "defineProperty" || name === "defineProperties") &&
      lowerer.isStdlibGlobal(base, "Object")
    )
      return { root: "Object", name };
    if ((name === "defineProperty" || name === "set") && lowerer.isStdlibGlobal(base, "Reflect"))
      return { root: "Reflect", name };
    return null;
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    ts.walkPreorder(sf, (node) => {
      staticTableIndexNodes++;
      if (ts.isCallExpression(node)) {
        const mutator = mutatorCallMember(node.expression);
        if (mutator !== null) facts.mutators.push({ node, root: mutator.root, name: mutator.name });
      }
      if (ts.isPropertyAccessExpression(node)) {
        const named = symbolOf(node);
        if (named !== undefined) {
          const parent = node.parent;
          const through =
            parent !== undefined &&
            ts.isPropertyAccessExpression(parent) &&
            !parent.questionDotToken &&
            parent.expression === node;
          const list = facts.propUses.get(named);
          if (list === undefined) facts.propUses.set(named, [{ node, through }]);
          else list.push({ node, through });
          if (isWriteTargetNode(node)) facts.propWrites.add(named);
        }
      } else if (ts.isElementAccessExpression(node)) {
        facts.elementAccesses.push({
          node,
          targetSym: symbolOf(node),
          objectSym: symbolOf(node.expression),
        });
      } else if (ts.isIdentifier(node)) {
        const symbol = lowerer.resolveValueSymbol(node);
        if (symbol !== null && symbol.valueDeclaration !== node && classValueEscapes(node))
          facts.escapedClasses.add(symbol);
      }
      return undefined;
    });
  }
  lowerer.staticTableFacts = facts;
  return facts;
}

/** Whether the class binding can be read before its declaration runs. A fold
 * replaces that read, so the TDZ check the lowering places on it -- a module
 * global, or a class init flag where there is no global -- would never run.
 * The fold is refused instead, and the computed key keeps its own refusal:
 * a build-time diagnostic is the honest answer, a silently dropped check is
 * not. */
function classBindingReadEarly(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  const classes = cycleEarlyClassSymbols(
    lowerer.program,
    lowerer.entry,
    lowerer.moduleOrder,
    lowerer.forkTargets.length === 0 && lowerer.workerTargets.length === 0,
  );
  cycleGuardQuestions++;
  return classes.has(symbol);
}

/** The questions the static symbol-key TDZ guard has asked since the last
 * read. Each answer is a set lookup, so the guard's work follows the keys it
 * is asked about and not the number of cycle bindings the program has; it
 * walked the whole bindings array per question when it scanned it. A scaling
 * test reads this count instead of timing the compile. */
let cycleGuardQuestions = 0;

/** The guard's questions since the last read. */
export function takeCycleGuardQuestions(): number {
  const count = cycleGuardQuestions;
  cycleGuardQuestions = 0;
  return count;
}

/** Whole-program census results by static-table property symbol: the table
 * graph does not change while lowering, and a computed key asks once per
 * use, so one proof per table serves the program. */
const staticTableImmutability = new WeakMap<ts.Symbol, boolean>();

/** The whole-program immutability census for a static symbol table: no write,
 * no dynamic read and no escape of the table or its owning class anywhere in
 * the program. Answered from the shared index (tableFacts), so the cost is
 * the size of this table's own uses rather than a pass over every AST. */
function tableImmutability(
  lowerer: Lowerer,
  tablePropSym: ts.Symbol,
  classSym: ts.Symbol | null,
): boolean {
  const cached = staticTableImmutability.get(tablePropSym);
  if (cached !== undefined) return cached;
  const answer = computeTableImmutability(lowerer, tablePropSym, classSym);
  staticTableImmutability.set(tablePropSym, answer);
  return answer;
}

function computeTableImmutability(
  lowerer: Lowerer,
  tablePropSym: ts.Symbol,
  classSym: ts.Symbol | null,
): boolean {
  const tableDecls = tablePropSym.valueDeclaration;
  if (tableDecls === undefined || !ts.isPropertyDeclaration(tableDecls)) return false;
  const table = tableDecls.initializer;
  if (table === undefined || !ts.isObjectLiteralExpression(table)) return false;
  const tableKeys = new Set<ts.Symbol>();
  for (const entry of table.properties.nodes) {
    if (!ts.isPropertyAssignment(entry)) return false;
    const sym = lowerer.checker.getSymbolAtLocation(entry.name);
    if (sym !== undefined) tableKeys.add(sym);
  }
  const tableName =
    ts.isIdentifier(tableDecls.name) || ts.isStringLiteral(tableDecls.name)
      ? tableDecls.name.text
      : null;
  if (tableName === null) return false;
  // A constructor passed to other code can mutate its static symbol table
  // there (`register(Table)` then `Table.Symbol.Tag = …`), which no
  // in-program write shows. The declaring class and every program subclass
  // are watched.
  const classSymbols = new Set<ts.Symbol>();
  if (classSym !== null) classSymbols.add(classSym);
  const classInfo = classSym !== null ? lowerer.classBySymbol.get(classSym) : undefined;
  // The owner's own descendants, walked from the class tree the collection
  // pass already maintains: enumerating every class and asking isSubclassOf
  // made a program with T tables and C classes cost T × C, almost all of them
  // unrelated. The generic-family and escape checks below are unchanged.
  if (classInfo !== undefined) {
    const stack: ClassInfo[] = [...classInfo.subclasses];
    const seen = new Set<ClassInfo>();
    while (stack.length > 0) {
      const other = stack.pop()!;
      if (seen.has(other)) continue;
      seen.add(other);
      if (other.decl?.name !== undefined) {
        const subclass = lowerer.checker.getSymbolAtLocation(other.decl.name);
        if (subclass !== undefined) classSymbols.add(subclass);
      }
      for (const child of other.subclasses) stack.push(child);
    }
  }
  const facts = tableFacts(lowerer);
  const exprHasTableProp = (expr: ts.Expression): boolean => {
    let byName = facts.tablePropByName.get(expr);
    if (byName === undefined) {
      byName = new Map();
      facts.tablePropByName.set(expr, byName);
    }
    const known = byName.get(tableName);
    if (known !== undefined) return known === tablePropSym;
    let answer: ts.Symbol | null = null;
    try {
      answer = lowerer.checker.getPropertyOfType(lowerer.typeOf(expr), tableName) ?? null;
    } catch {
      answer = null;
    }
    byName.set(tableName, answer);
    return answer === tablePropSym;
  };
  const touchesTableObject = (raw: ts.Expression): boolean => {
    const expr = unwrapTarget(raw);
    const own = lowerer.checker.getSymbolAtLocation(expr);
    if (own === tablePropSym) return true;
    if (ts.isPropertyAccessExpression(expr)) {
      if (lowerer.checker.getSymbolAtLocation(expr.name) === tablePropSym) return true;
      if (expr.name.text === tableName && exprHasTableProp(unwrapTarget(expr.expression)))
        return true;
    }
    if (ts.isElementAccessExpression(expr)) {
      const recv = unwrapTarget(expr.expression);
      const recvClass = ts.isIdentifier(recv) ? lowerer.resolveValueSymbol(recv) : null;
      if (
        lowerer.checker.getSymbolAtLocation(recv) === tablePropSym ||
        exprHasTableProp(recv) ||
        (recvClass !== null && classSymbols.has(recvClass))
      )
        return true;
      if (
        ts.isStringLiteralLike(expr.argumentExpression) &&
        expr.argumentExpression.text === tableName
      )
        return true;
    }
    return false;
  };
  const touchesOwningClass = (raw: ts.Expression): boolean => {
    const expr = unwrapTarget(raw);
    const cv = ts.isIdentifier(expr) ? lowerer.resolveValueSymbol(expr) : null;
    return (cv !== null && classSymbols.has(cv)) || exprHasTableProp(expr);
  };
  // A use of the table VALUE that is not a member read of it observes the
  // table dynamically: an alias, an argument, a callee, a bracket read.
  for (const use of facts.propUses.get(tablePropSym) ?? []) if (!use.through) return false;
  // A write to the table member or to any of its keys.
  if (facts.propWrites.has(tablePropSym)) return false;
  for (const key of tableKeys) if (facts.propWrites.has(key)) return false;
  // A bracket read or write naming the table or one of its keys, or reading
  // the table (or the owning class) through an index.
  for (const access of facts.elementAccesses) {
    if (
      access.targetSym !== undefined &&
      (access.targetSym === tablePropSym || tableKeys.has(access.targetSym))
    )
      return false;
    if (access.objectSym === tablePropSym || exprHasTableProp(unwrapTarget(access.node.expression)))
      return false;
  }
  for (const mutator of facts.mutators) {
    const node = mutator.node;
    const first = node.arguments.nodes[0];
    if (first === undefined || ts.isSpreadElement(first)) continue;
    if (touchesTableObject(first)) return false;
    if (touchesOwningClass(first)) {
      const keyArg = node.arguments.nodes[1];
      const mayWriteTable =
        mutator.name === "assign" ||
        mutator.name === "defineProperties" ||
        keyArg === undefined ||
        !ts.isStringLiteralLike(keyArg) ||
        keyArg.text === tableName;
      if (mayWriteTable) return false;
    }
  }
  // A class value handed to code the program does not control.
  for (const symbol of classSymbols) if (facts.escapedClasses.has(symbol)) return false;
  return true;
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
  const staticTable = staticTableSymbolKeyOf(lowerer, key);
  if (staticTable !== null) return staticTable;
  if (
    !ts.isIdentifier(key) &&
    (!ts.isPropertyAccessExpression(key) || key.questionDotToken || !ts.isIdentifier(key.name))
  )
    return null;
  const type = lowerer.typeOf(key);
  if (!(type.flags & (ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.ESSymbol))) return null;
  const id = ts.isPropertyAccessExpression(key) ? key.name : key;
  if (!ts.isIdentifier(id)) return null;
  const sym = lowerer.resolveValueSymbol(id);
  return sym ? classSymbolKeyOfSymbol(lowerer, sym) : null;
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
  if (decls.length === 1 && decl && ts.isPropertyAssignment(decl)) {
    const key = cjsTableSymbolKeyOf(lowerer, sym, decl);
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
    ) {
      // A conservative "might be read early" answer is not a fact about the
      // binding: leave no cached verdict behind, so a later resolution asks
      // again (the entry set at the top is only the recursion guard).
      cache.delete(sym);
      return null;
    }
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
  ) {
    // Same as the alias path: do not cache a conservative early-use refusal.
    cache.delete(sym);
    return null;
  }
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
): boolean {
  let written = false;
  const targets = (node: ts.Node): boolean => {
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
    if (!ts.sourceTextIncludes(sf, name)) continue;
    ts.walkPreorder(sf, (node) => {
      if (written) return "stop";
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
