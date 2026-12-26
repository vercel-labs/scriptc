/* Hot dynamic-tier functions (SC6101, diagnostics/dynamic-tier.ts): the
 * functions of a program that compile to the dynamic tier (ir/tiers.ts) and
 * likely run often, so a build can name them. Without a profile, a function
 * counts as likely hot when a dynamic operation runs on every iteration of
 * one of its loops, when a loop calls it, or when it calls itself. Dynamic code that
 * runs once (setup code that reads an `any` configuration, for example)
 * stays quiet.
 *
 * The tier assignment is the one lowering made (Lowerer.dynamicFunctions);
 * this module ranks its functions and says why each one is dynamic, from
 * the source at its dynamic operations. A function is named only when the
 * source says why (an `any`, an untyped `JSON.parse` result, an untyped
 * JavaScript file): functions dynamic for operations without a static
 * lowering would stay dynamic with more types.
 *
 * Strict mode's SC6107 (dynamicTierWarnings) names every dynamic-tier
 * function the program compiles, cold ones included, and each module's top
 * level when it operates on dynamic values: there, the source's silence is
 * the point, so a function without a named cause is reported too. */
import { relative } from "node:path";
import type { ScrDiagnostic } from "../../diagnostics/diagnostic.js";
import {
  dynamicTierDiag,
  strictDynamicTierDiag,
  type DynamicTierPackageCount,
  type HotReason,
  type UntypedCause,
  type UntypedConstruct,
} from "../../diagnostics/dynamic-tier.js";
import type { IrExpr, IrFunction, IrModule, IrStmt, SrcLoc } from "../../ir/ir.js";
import {
  dynamicOperationOf,
  dynamicOperationSites,
  type DynamicOperationSite,
} from "../../ir/tiers.js";
import { everyExprChild, everyStmtChild, everyStmtList } from "../../ir/traverse.js";
import * as ts from "../ts7/adapter.js";
import { isCheckedJsSourceFile, isJsSourceFile } from "../program.js";
import { isInstalledPackagePath } from "../resolve.js";
import { classCrossings, type ClassCrossing } from "./class-crossing.js";
import { isDictionaryWriteHelper } from "./dict-writes.js";
import type { DynamicSlot, Lowerer } from "./lowerer.js";

export interface HotDynamicFunction {
  /** The IR function name (`%Point.norm`, `parse`, ...). */
  name: string;
  loc: SrcLoc;
  hot: HotReason;
  /** Dynamic operations inside the function's loops. */
  loopOperations: number;
  cause: UntypedCause;
  /** The source construct the named dynamic operation came from. */
  construct: UntypedConstruct | null;
}

export interface DynamicFunctionFact {
  name: string;
  loc: SrcLoc;
  /** Why the function likely runs often; null for a cold function. */
  hot: HotReason | null;
  /** Why its values are untyped; null when the source does not say. */
  cause: UntypedCause | null;
}

export interface DynamicTierReport {
  /** Likely-hot dynamic functions in the program's own files, most likely
   * hot first. */
  hot: HotDynamicFunction[];
  /** EVERY non-generated dynamic-tier function in the program's own files,
   * hot or cold, and each module's top level when it operates on dynamic
   * values, with the cause when the source names one (strict mode's
   * SC6107). */
  all: DynamicFunctionFact[];
  /** Dynamic-tier functions in npm packages, by package. */
  packages: DynamicTierPackageCount[];
}

interface FunctionFacts {
  /** Dynamic operations in the parts of the function's loops that run on
   * every iteration. */
  loopSites: DynamicOperationSite[];
  /** Callee names of direct calls, and whether each runs on every
   * iteration of a loop. */
  calls: { callee: string; inLoop: boolean }[];
}

/** Walks a function body by structure: a loop's condition, update and body
 * repeat, while a `for` loop's initializer and a `for...of` loop's iterable
 * run once. (Locations cannot tell them apart: lowering may give a loop's
 * repeated parts the whole statement's span.) */
function factsOf(fn: IrFunction): FunctionFacts {
  const facts: FunctionFacts = { loopSites: [], calls: [] };
  const expr = (e: IrExpr, inLoop: boolean): void => {
    if (inLoop) {
      const operation = dynamicOperationOf(e);
      if (operation !== null) facts.loopSites.push({ operation, loc: e.loc });
    }
    if (e.kind === "call") facts.calls.push({ callee: e.callee, inLoop });
    everyExprChild(
      e,
      (child) => {
        expr(child, inLoop);
        return true;
      },
      (child) => {
        stmt(child, inLoop);
        return true;
      },
    );
  };
  const children = (s: IrStmt, inLoop: boolean): void => {
    everyStmtChild(
      s,
      (child) => {
        expr(child, inLoop);
        return true;
      },
      (child) => {
        stmt(child, inLoop);
        return true;
      },
    );
  };
  const stmt = (s: IrStmt, inLoop: boolean): void => {
    switch (s.kind) {
      case "for":
        if (s.init !== null) stmt(s.init, inLoop);
        if (s.cond !== null) expr(s.cond, true);
        if (s.update !== null) stmt(s.update, true);
        for (const b of s.body) stmt(b, true);
        return;
      case "forOf":
        expr(s.iterable, inLoop);
        for (const b of s.body) stmt(b, true);
        return;
      case "while":
      case "doWhile":
        children(s, true);
        return;
      default:
        children(s, inLoop);
    }
  };
  for (const s of fn.body) stmt(s, false);
  return facts;
}

/** The package directory name of a node_modules path (`@scope/name` or `name`). */
function packageOf(file: string): string {
  const parts = file.split("/");
  const at = parts.lastIndexOf("node_modules");
  const first = parts[at + 1] ?? "";
  return first.startsWith("@") ? `${first}/${parts[at + 2] ?? ""}` : first;
}

/** The innermost node spanning [start, end). */
function nodeAt(sf: ts.SourceFile, start: number, end: number): ts.Node {
  let node: ts.Node = sf;
  for (;;) {
    let next: ts.Node | undefined;
    ts.forEachChild(node, (child) => {
      if (ts.tokenStartOfNode(child) <= start && end <= child.end) {
        next = child;
        return true;
      }
      return undefined;
    });
    if (next === undefined) return node;
    node = next;
  }
}

/** The identifier an operand reads through (`items` in `items[i].x`). */
function rootIdentifier(node: ts.Node): ts.Identifier | null {
  let n: ts.Node = node;
  for (;;) {
    if (ts.isIdentifier(n)) return n;
    if (
      ts.isPropertyAccessExpression(n) ||
      ts.isElementAccessExpression(n) ||
      ts.isCallExpression(n)
    )
      n = n.expression;
    else if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
    else return null;
  }
}

function isJsonParse(node: ts.Node | undefined): boolean {
  if (node === undefined || !ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "JSON" &&
    callee.name.text === "parse"
  );
}

/** Bindings that hold a value: variables, parameters and properties (not
 * types, classes or functions, whose names an operand may also mention). */
const VALUE_BINDING =
  ts.SymbolFlags.FunctionScopedVariable |
  ts.SymbolFlags.BlockScopedVariable |
  ts.SymbolFlags.Property;

/** Why an identifier holds a value without a static type, or null. */
function identifierCause(lowerer: Lowerer, id: ts.Identifier, depth = 0): UntypedCause | null {
  let symbol = lowerer.checker.getSymbolAtLocation(id);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  if (symbol === undefined || (symbol.flags & VALUE_BINDING) === 0) return null;
  const decl = symbol.declarations?.[0];
  // An unannotated `for (const item of items)` variable: name `items`.
  if (
    depth < 4 &&
    decl !== undefined &&
    ts.isVariableDeclaration(decl) &&
    decl.type === undefined &&
    ts.isVariableDeclarationList(decl.parent) &&
    ts.isForOfStatement(decl.parent.parent)
  ) {
    const iterated = rootIdentifier(decl.parent.parent.expression);
    if (iterated !== null) {
      const cause = identifierCause(lowerer, iterated, depth + 1);
      if (cause !== null) return cause;
    }
  }
  if (decl !== undefined && ts.isVariableDeclaration(decl) && isJsonParse(decl.initializer))
    return { kind: "json-binding", name: id.text };
  const type = lowerer.checker.getTypeAtLocation(id);
  if ((type.flags & ts.TypeFlags.Any) !== 0) return { kind: "any", name: id.text };
  return null;
}

/** A dynamic slot (localized failure): the node's declared type degraded
 * to the checked dynamic, wholly or in pieces. Null while nothing degraded. */
function slotCause(lowerer: Lowerer, n: ts.Node): UntypedCause | null {
  if (lowerer.degradedTypes.size === 0) return null;
  if (!ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n)) return null;
  // The declared type of the binding or property, not its narrowed flow
  // type (narrowing makes new checker types).
  let symbol = lowerer.checker.getSymbolAtLocation(ts.isIdentifier(n) ? n : n.name);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  const type =
    symbol !== undefined && (symbol.flags & VALUE_BINDING) !== 0
      ? lowerer.checker.getTypeOfSymbol(symbol)
      : lowerer.checker.getTypeAtLocation(n);
  const id = (type as { id?: number }).id ?? -1;
  // A whole degraded type, or a dynamic piece of a pushed-down one. A type
  // that is also a slot of its own belongs to that slot, not to a container
  // it is a piece of.
  const owner = lowerer.degradedTypes.has(id) ? undefined : lowerer.lenientPieces.get(id);
  if (!lowerer.degradedTypes.has(id) && owner === undefined) return null;
  const text = ts.getTextOfNode(n);
  const declaredType = lowerer.checker.typeToString(type);
  return {
    kind: "slot",
    name: text.length > 40 ? `${text.slice(0, 37)}...` : text,
    declaredType,
    ...(owner !== undefined && owner !== declaredType ? { owner } : {}),
  };
}

/** Why a node's value has no static type, or null. */
function nodeCause(lowerer: Lowerer, n: ts.Node): UntypedCause | null {
  if (isJsonParse(n)) return { kind: "json" };
  const slot = slotCause(lowerer, n);
  if (slot !== null) return slot;
  const id = rootIdentifier(n);
  return id === null ? null : identifierCause(lowerer, id);
}

/** Why the dynamic operation at `loc` has no static type, and the node
 * that names the cause (none for an untyped JavaScript file). The site's
 * own subexpressions are asked first (the operand of a dynamic
 * `for...of`), then its ancestors. */
function causeSiteAt(
  lowerer: Lowerer,
  loc: SrcLoc,
): { cause: UntypedCause; node?: ts.Node } | null {
  const sf = lowerer.program.getSourceFile(loc.file);
  if (sf === undefined) return null;
  if (isJsSourceFile(sf) && !isCheckedJsSourceFile(sf, lowerer.projectCheckJs))
    return { cause: { kind: "javascript" } };
  const node = nodeAt(sf, loc.start, loc.end);
  let found: { cause: UntypedCause; node: ts.Node } | null = null;
  const ask = (n: ts.Node): void => {
    const cause = nodeCause(lowerer, n);
    if (cause !== null) found = { cause, node: n };
  };
  const descend = (n: ts.Node, depth: number): void => {
    if (found !== null || depth > 3) return;
    ask(n);
    if (found === null)
      ts.forEachChild(n, (child) => (descend(child, depth + 1), found !== null || undefined));
  };
  descend(node, 0);
  for (
    let n: ts.Node | undefined = node.parent;
    found === null && n !== undefined && n !== sf;
    n = n.parent
  )
    ask(n);
  return found;
}

/** The first dynamic operation whose source names an untyped cause, loop
 * sites first, with the site and the node the cause search named. */
function namedCause(
  lowerer: Lowerer,
  sites: readonly { loc: SrcLoc }[],
): { site: { loc: SrcLoc }; cause: UntypedCause; node?: ts.Node } | null {
  for (const site of sites) {
    const found = causeSiteAt(lowerer, site.loc);
    if (found !== null) return { site, ...found };
  }
  return null;
}

/** The checked type of `node` as the warning spells it. */
function typeText(lowerer: Lowerer, node: ts.Node): string {
  const text = lowerer.checker.typeToString(lowerer.checker.getTypeAtLocation(node));
  return text.length > 48 ? `${text.slice(0, 45)}...` : text;
}

/** The first property or element access in `root`, in source order: the
 * value a loop's condition reads is usually the untyped one. */
function firstAccess(
  root: ts.Node,
): ts.PropertyAccessExpression | ts.ElementAccessExpression | null {
  let found: ts.PropertyAccessExpression | ts.ElementAccessExpression | null = null;
  const walk = (n: ts.Node): void => {
    if (found !== null) return;
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      found = n;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(root);
  return found;
}

/** The source construct the named dynamic operation came from: the loop it
 * runs in (with the type of the value that loop reads) or the operation's
 * own shape. */
function constructAt(
  lowerer: Lowerer,
  loc: SrcLoc,
  cause: UntypedCause | null,
  causeNode: ts.Node | undefined,
): UntypedConstruct | null {
  const sf = lowerer.program.getSourceFile(loc.file);
  if (sf === undefined) return null;
  const node = nodeAt(sf, loc.start, loc.end);
  // An untyped JavaScript file has no type annotations: every value a loop
  // reads there is `any`.
  const anyFile = cause?.kind === "javascript";
  for (let n: ts.Node | undefined = node; n !== undefined && n !== sf; n = n.parent) {
    if (ts.isForOfStatement(n))
      return { kind: "for-of", type: anyFile ? "any" : typeText(lowerer, n.expression) };
    if (ts.isForStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) {
      const access = firstAccess(n);
      const source = anyFile ? null : access !== null ? access.expression : (causeNode ?? node);
      const type = source === null ? "any" : typeText(lowerer, source);
      return { kind: ts.isForStatement(n) ? "for" : "while", type };
    }
    if (ts.isFunctionLike(n)) break;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    return { kind: "property", type: typeText(lowerer, node.expression) };
  if (ts.isCallExpression(node) || ts.isNewExpression(node))
    return { kind: "call", type: typeText(lowerer, node.expression) };
  if (ts.isObjectLiteralExpression(node)) return { kind: "object-literal" };
  if (ts.isArrayLiteralExpression(node)) return { kind: "array-literal" };
  const id = causeNode === undefined ? null : rootIdentifier(causeNode);
  return id === null ? null : { kind: "operation", type: typeText(lowerer, id) };
}

/** Generated functions (see scanDynamicTier), after any module prefix. */
const GENERATED = /^%*(?:m\d+\.)?%*(?:dyn|caught|init)\./;

/** Generated signature adapters (`%fn.adapt.*`, `%fn.variadic.*`, `%fn.exact.*`): they call a
 * function value through a slot whose signature differs, which is the cost of a coercion, not a
 * function an author can type. Strict mode does not name them (0.5.1's adapters were static). */
const ADAPTER_HELPER = /^%+(?:m\d+\.)?%*fn\.(?:adapt|variadic|exact)\./;

/** A generated method-value adapter: it forwards the call receiver a method value reads. */
const METHOD_VALUE_HELPER = /^%+(?:m\d+\.)?%*method\.(?:value|receiver):/;

/** A module's top level (`%init.*`). Strict mode names it when it operates
 * on dynamic values; the hot ranking never does. */
const TOP_LEVEL = /^%*(?:m\d+\.)?%*init\./;

/** A generated class-dispatch helper (`%class.branchProperties:Box`,
 * `%method.receiver:Box`, `%prototype.data.Box`, `%dyn.class.*`). Strict
 * mode names them because they compile to the dynamic tier, but they are
 * the cost of a crossing, not functions an author can type: their cause is
 * the crossing. */
const CLASS_HELPER = /^%+(?:m\d+\.)?%*(?:class|method|prototype|dyn)(?:\.|:)/;

/** The generated helpers that belong to one class or one member dispatch
 * (as opposed to the keyed tables every boxed class shares). Their class
 * references are the classes a caller actually dispatches on. */
const CLASS_SPECIFIC_HELPER =
  /^%+(?:m\d+\.)?%*(?:method\.(?:receiver|value):|prototype\.data\.|dyn\.class\.cast:|dyn\.class\.protocol|class\.[^:]+:)/;

/** The class a generated helper's name spells (`%method.receiver:Box`). */
const HELPER_CLASS = [
  /^%+(?:m\d+\.)?%*method\.receiver:(.+)$/,
  /^%+(?:m\d+\.)?%*prototype\.data\.(.+)$/,
  /^%+(?:m\d+\.)?%*dyn\.class\.cast:(.+)$/,
  /^%+(?:m\d+\.)?%*class\.[^:]+:([^:]+)/,
];

/** The classes a function's body mentions as class-dispatch machinery: the
 * classes it checks, reads or writes, or whose helpers it names. */
function classRefsOf(fn: IrFunction): Set<string> {
  const found = new Set<string>();
  const addType = (type: { kind: string; className?: string } | undefined): void => {
    if (type !== undefined && type.kind === "object" && type.className !== undefined)
      found.add(type.className);
    else if (type !== undefined && type.kind === "classval" && type.className !== undefined)
      found.add(type.className);
  };
  everyStmtList(fn.body, {
    stmt: (s) => {
      if (s.kind === "fieldSet") found.add(s.className);
      return true;
    },
    expr: (e) => {
      if (e.kind === "call") {
        for (const pattern of HELPER_CLASS) {
          const match = pattern.exec(e.callee);
          if (match !== null) found.add(match[1]!);
        }
      } else if (e.kind === "dynCheck") {
        addType(e.type);
      } else if (e.kind === "dynFrom") {
        addType(e.value.type);
        addType(e.type);
      } else if (e.kind === "fieldGet") {
        found.add(e.className);
      } else if (e.kind === "classRef") {
        found.add(e.className);
      } else if (e.kind === "instanceOf") {
        found.add(e.className);
      }
      if (e.kind === "libCall") {
        for (const arg of e.args)
          if (arg.kind === "strLit" && arg.value.startsWith("object:"))
            found.add(arg.value.slice("object:".length));
      }
      return true;
    },
  });
  return found;
}

/** Each function's class references, including the classes it reaches
 * through the generated helpers it calls (a protocol dispatcher names the
 * class its branches check). The sets propagate along call edges to their
 * callers; a function enters the queue again only when its set grew, so a
 * chain costs one pass per new class, not one pass per round. */
function classRefsByFunction(functions: readonly IrFunction[]): Map<string, Set<string>> {
  const refs = new Map<string, Set<string>>();
  const callers = new Map<string, string[]>();
  for (const fn of functions) {
    refs.set(fn.name, classRefsOf(fn));
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e) => {
        // Only the class-dispatch helpers carry a class's identity to their
        // caller. A shared catch/iterator helper (`%caught.*`) can mention
        // several unrelated classes, and inheriting those would blame a
        // typed function for a crossing it does not touch.
        if (e.kind !== "call" || !CLASS_SPECIFIC_HELPER.test(e.callee)) return true;
        const list = callers.get(e.callee);
        if (list === undefined) callers.set(e.callee, [fn.name]);
        else list.push(fn.name);
        return true;
      },
    });
  }
  const queue: string[] = [];
  const queued = new Set<string>();
  for (const [name, set] of refs)
    if (set.size > 0) {
      queue.push(name);
      queued.add(name);
    }
  while (queue.length > 0) {
    const name = queue.pop()!;
    queued.delete(name);
    const own = refs.get(name)!;
    for (const caller of callers.get(name) ?? []) {
      const target = refs.get(caller);
      if (target === undefined) continue;
      let grew = false;
      for (const className of own)
        if (!target.has(className)) {
          target.add(className);
          grew = true;
        }
      if (grew && !queued.has(caller)) {
        queued.add(caller);
        queue.push(caller);
      }
    }
  }
  return refs;
}

/** The cause of a demoted function that the source's untyped values do not
 * explain: the class crossing that made its operations dynamic. Null when
 * no crossing of a class it reaches is known. */
function classCrossingCause(
  fn: IrFunction,
  refs: ReadonlyMap<string, ReadonlySet<string>>,
  crossings: ReadonlyMap<string, readonly ClassCrossing[]>,
): UntypedCause | null {
  const classes = refs.get(fn.name);
  if (classes === undefined || classes.size === 0) return null;
  const candidates: ClassCrossing[] = [];
  for (const className of classes) candidates.push(...(crossings.get(className) ?? []));
  if (candidates.length === 0) return null;
  // The closest crossing in the same file, else the closest anywhere.
  const sameFile = candidates.filter((crossing) => crossing.loc.file === fn.loc.file);
  const pool = sameFile.length > 0 ? sameFile : candidates;
  let best = pool[0]!;
  let distance = Math.abs(best.loc.start - fn.loc.start);
  for (const crossing of pool) {
    const current = Math.abs(crossing.loc.start - fn.loc.start);
    if (current < distance) {
      best = crossing;
      distance = current;
    }
  }
  return {
    kind: "class-crossing",
    name: best.name,
    className: best.name,
    where: best.where,
    ...(best.callback === true ? { callback: true } : {}),
    ...(best.parameter === undefined ? {} : { parameter: best.parameter }),
  };
}

/** Generated helpers that repeat their callers' locations: `%dyn.*` and
 * `%caught.*`, but not a module's top level (`%init.*`). */
const HELPERS = /^%*(?:m\d+\.)?%*(?:dyn|caught)\./;

/** The likely-hot dynamic-tier functions of `module` (see the header). */
export function scanDynamicTier(
  lowerer: Lowerer,
  module: IrModule,
  root: string,
): DynamicTierReport {
  const facts = new Map<string, FunctionFacts>();
  for (const fn of module.functions) facts.set(fn.name, factsOf(fn));
  // Functions some loop calls directly.
  const calledInLoop = new Set<string>();
  for (const fn of module.functions) {
    const f = facts.get(fn.name)!;
    for (const call of f.calls) if (call.inLoop) calledInLoop.add(call.callee);
  }
  interface Pending {
    fn: IrFunction;
    fact: DynamicFunctionFact;
    named: ReturnType<typeof namedCause>;
    reason: HotReason | null;
    topLevel: boolean;
    loopOperations: number;
  }
  const pending: Pending[] = [];
  const packages = new Map<string, number>();
  for (const fn of module.functions) {
    // Generated `%dyn.*` helpers are dynamic operations lowered out of line
    // and `%caught.*` helpers test caught values: neither is a function to
    // name. A module's top level (`%init.*`) is named by strict mode only,
    // never ranked as hot.
    const topLevel = TOP_LEVEL.test(fn.name);
    if (
      fn.tier !== "dynamic" ||
      (GENERATED.test(fn.name) && !topLevel) ||
      isDictionaryWriteHelper(fn)
    )
      continue;
    if (isInstalledPackagePath(fn.loc.file)) {
      const name = packageOf(fn.loc.file);
      packages.set(name, (packages.get(name) ?? 0) + 1);
      continue;
    }
    const f = facts.get(fn.name)!;
    const sites = dynamicOperationSites(fn);
    const inLoops = f.loopSites;
    const recursive = f.calls.some((c) => c.callee === fn.name);
    const reason: HotReason | null = topLevel
      ? null
      : inLoops.length > 0
        ? "loop"
        : calledInLoop.has(fn.name)
          ? "called-in-loop"
          : recursive
            ? "recursive"
            : null;
    // Only functions the source makes dynamic are named: ones dynamic for
    // operations without a static lowering would stay dynamic with more types.
    const looped = new Set(inLoops.map((s) => `${s.loc.file}:${s.loc.start}:${s.loc.end}`));
    const rest = sites.filter((s) => !looped.has(`${s.loc.file}:${s.loc.start}:${s.loc.end}`));
    const named = namedCause(lowerer, [...inLoops, ...rest]);
    pending.push({
      fn,
      fact: { name: fn.name, loc: fn.loc, hot: reason, cause: named?.cause ?? null },
      named,
      reason,
      topLevel,
      loopOperations: inLoops.length,
    });
  }
  // The class crossings that explain a demoted function whose own source
  // names no untyped value: the property bag and dispatch helpers exist
  // because an instance of the class reached untyped code somewhere else.
  // Most programs need no crossings; the walk runs only when a function has
  // no named cause or is a generated class helper (whose inherited location
  // can sit on the untyped access that used it, but whose fixable cause is
  // the crossing).
  if (pending.some((p) => p.fact.cause === null || CLASS_HELPER.test(p.fn.name))) {
    const crossings = new Map<string, ClassCrossing[]>();
    for (const crossing of classCrossings(lowerer, module.functions, root)) {
      const list = crossings.get(crossing.className);
      if (list === undefined) crossings.set(crossing.className, [crossing]);
      else list.push(crossing);
    }
    const classRefs = crossings.size === 0 ? null : classRefsByFunction(module.functions);
    for (const p of pending) {
      const helper = CLASS_HELPER.test(p.fn.name);
      if (p.fact.cause !== null && !helper) continue;
      const crossing = classRefs === null ? null : classCrossingCause(p.fn, classRefs, crossings);
      if (crossing !== null) p.fact.cause = crossing;
    }
  }
  const hot: HotDynamicFunction[] = [];
  const all: DynamicFunctionFact[] = [];
  for (const { fn, fact, named, reason, topLevel, loopOperations } of pending) {
    // A top level that is dynamic only because the code it runs calls a
    // dynamic function would stay dynamic until that function is fixed; strict
    // mode already fails on the function, so the top level is named only when
    // its own values are untyped.
    if (topLevel && fact.cause === null) continue;
    // Strict mode names every dynamic function, cold ones included, with the
    // cause when the source gives one.
    all.push(fact);
    // SC6101 names only functions whose own source gives the untyped cause;
    // a class crossing explains strict mode's SC6107 entry, but the hot list
    // stays as it was so a class view does not turn unrelated typed loops
    // hot.
    if (reason === null || named === null) continue;
    hot.push({
      name: fn.name,
      loc: fn.loc,
      hot: reason,
      loopOperations,
      cause: named.cause,
      construct: constructAt(lowerer, named.site.loc, named.cause, named.node),
    });
  }
  const rank = { loop: 0, "called-in-loop": 1, recursive: 2 } as const;
  // Functions that rank alike list in source order: by the file's place in
  // the module order, then by position.
  const fileOrder = new Map(lowerer.moduleOrder.map((sf, index) => [sf.fileName, index]));
  const fileRank = (file: string): number => fileOrder.get(file) ?? lowerer.moduleOrder.length;
  hot.sort(
    (a, b) =>
      rank[a.hot] - rank[b.hot] ||
      b.loopOperations - a.loopOperations ||
      fileRank(a.loc.file) - fileRank(b.loc.file) ||
      (a.loc.file < b.loc.file ? -1 : a.loc.file > b.loc.file ? 1 : 0) ||
      a.loc.start - b.loc.start,
  );
  // The strict list keeps the hot order first, then the cold functions in
  // source order.
  all.sort(
    (a, b) =>
      (a.hot === null ? 3 : rank[a.hot]) - (b.hot === null ? 3 : rank[b.hot]) ||
      fileRank(a.loc.file) - fileRank(b.loc.file) ||
      (a.loc.file < b.loc.file ? -1 : a.loc.file > b.loc.file ? 1 : 0) ||
      a.loc.start - b.loc.start,
  );
  return {
    hot,
    all,
    packages: [...packages]
      .map(([name, functions]) => ({ name, functions }))
      .sort((a, b) => b.functions - a.functions || (a.name < b.name ? -1 : 1)),
  };
}

/** The name the source binds a function expression to (`totals` in
 * `const totals = (rows) => ...`), or null. */
function boundName(lowerer: Lowerer, loc: SrcLoc): string | null {
  const sf = lowerer.program.getSourceFile(loc.file);
  if (sf === undefined) return null;
  const parent = nodeAt(sf, loc.start, loc.end).parent;
  if (
    parent !== undefined &&
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    ts.isIdentifier(parent.name)
  )
    return parent.name.text;
  return null;
}

/** A function's name as the source spells it, without a module prefix
 * (`%%m144.Session.finish` → `Session.finish`, `m163.find` → `find`). A
 * function expression (`%fn.<hash>`, with `_<name>` when the expression is
 * named) takes its own name, else the name it is bound to, else
 * `anonymous function`. */
function displayName(lowerer: Lowerer, f: { name: string; loc: SrcLoc }): string {
  // A generated signature adapter (`%fn.adapt.*`): name it after the function expression the user
  // passed at the call site, which is the adapter's location, so strict points at the source.
  if (ADAPTER_HELPER.test(f.name) || METHOD_VALUE_HELPER.test(f.name)) {
    // Name a generated adapter after the member or function expression the user passed at the call
    // site (its location), so strict points at the source rather than at the helper.
    const sf = lowerer.program.getSourceFile(f.loc.file);
    const text = sf === undefined ? "" : sf.text.slice(f.loc.start, f.loc.end).trim();
    if (text !== "" && text.length <= 40 && !text.includes("\n"))
      return ADAPTER_HELPER.test(f.name) || text.includes(".") ? text : "method value";
  }
  const plain = f.name
    .replace(/^%+/, "")
    .replace(/^m\d+\./, "")
    .replace(/^%+/, "");
  if (plain.startsWith("init.")) return "<top level>";
  const lambda = /^fn\.[0-9a-f]+(?:_(.+))?$/.exec(plain);
  if (lambda === null) return plain;
  return lambda[1] ?? boundName(lowerer, f.loc) ?? "anonymous function";
}

/** Both dynamic-tier findings of the program lowering produced, from one
 * scan: `hot` is SC6101 for the likely-hot functions with untyped values
 * (null when there are none), and `strict` is SC6107, strict mode's finding
 * for EVERY dynamic-tier function in the program's own files (cold ones
 * too), a module top level with untyped values, and the untyped npm package
 * functions (null when there are none). Paths are relative to `root`, the
 * entry's directory. */
export function dynamicTierWarnings(
  lowerer: Lowerer,
  module: IrModule,
  root: string,
): { hot: ScrDiagnostic | null; strict: ScrDiagnostic | null } {
  const report = scanDynamicTier(lowerer, module, root);
  const where = (loc: SrcLoc): string => {
    const sf = lowerer.program.getSourceFile(loc.file);
    const line = sf === undefined ? 0 : ts.getLineAndCharacterOfPosition(sf, loc.start).line + 1;
    return `${relative(root, loc.file) || loc.file}:${line}`;
  };
  const entry = (f: DynamicFunctionFact, construct?: UntypedConstruct) => ({
    name: displayName(lowerer, f),
    where: where(f.loc),
    loc: f.loc,
    cause: f.cause,
    hot: f.hot,
    ...(construct === undefined ? {} : { construct }),
  });
  const first = report.hot[0];
  const top = report.all[0];
  return {
    hot:
      first === undefined
        ? null
        : dynamicTierDiag(
            report.hot.map((f) => entry(f, f.construct ?? undefined)),
            report.packages,
            first.loc,
          ),
    strict:
      top === undefined && report.packages.length === 0
        ? null
        : strictDynamicTierDiag(
            report.all
              .map((f) => entry(f))
              .filter(
                (e, i, all) =>
                  all.findIndex((other) => other.name === e.name && other.where === e.where) === i,
              ),
            report.packages,
            top?.loc ?? {
              file: lowerer.moduleOrder[0]?.fileName ?? module.sourceFile,
              start: 0,
              end: 0,
            },
          ),
  };
}

/** Localized failure: dynamic operations attributed to each dynamic slot
 * of `slots` (by index), over the dynamic-tier functions of the program. A
 * site counts for the slot the SC6101 cause search names at it: the slot
 * declared by the binding the site reads (for a dynamic piece, the binding
 * its access starts from), or else the one slot of the declared type. */
export function dynamicSlotOperationCounts(
  lowerer: Lowerer,
  bodies: readonly IrFunction[],
  slots: readonly DynamicSlot[],
): number[] {
  const counts = slots.map(() => 0);
  if (lowerer.degradedTypes.size === 0) return counts;
  for (const fn of bodies) {
    // Generated helpers repeat their callers' locations; top-level code
    // (`%init.*`) counts like any function.
    if (HELPERS.test(fn.name)) continue;
    for (const site of dynamicOperationSites(fn)) {
      const found = causeSiteAt(lowerer, site.loc);
      if (found?.cause.kind !== "slot" || found.node === undefined) continue;
      const declaredType = found.cause.owner ?? found.cause.declaredType;
      const index = slotOfSite(lowerer, slots, found.node, declaredType, found.cause.owner);
      if (index >= 0) counts[index]!++;
    }
  }
  return counts;
}

/** The index in `slots` of the slot a dynamic operation on `node` (an
 * identifier or property access the cause search named) belongs to, or -1
 * when the declared type is not one slot's and no declaration says. */
function slotOfSite(
  lowerer: Lowerer,
  slots: readonly DynamicSlot[],
  node: ts.Node,
  declaredType: string,
  owner: string | undefined,
): number {
  const candidates: number[] = [];
  slots.forEach((slot, i) => {
    if (slot.failure.declaredType === declaredType) candidates.push(i);
  });
  if (candidates.length <= 1) return candidates[0] ?? -1;
  // The binding: the identifier or property itself for a whole slot, the
  // root of the access for a piece of a container.
  const named =
    owner !== undefined
      ? rootIdentifier(node)
      : ts.isPropertyAccessExpression(node)
        ? node.name
        : node;
  if (named === null) return -1;
  let symbol = lowerer.checker.getSymbolAtLocation(named);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  for (const decl of symbol?.declarations ?? []) {
    const file = ts.getSourceFileOfNode(decl).fileName;
    const start = ts.tokenStartOfNode(decl);
    const index = candidates.find((i) => {
      const loc = slots[i]!.loc;
      return loc.file === file && loc.start >= start && loc.start < decl.end;
    });
    if (index !== undefined) return index;
  }
  return -1;
}
