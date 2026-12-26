/* Import-cycle initialization state: module bindings of a cycle that some
 * read or write can reach before their declarations ran
 * (cycleEarlyBindings) get a BOOL initialization flag. The declaring
 * module's %init sets the flag right after the declaration's store, and
 * every access from code that can run earlier checks it first — Node's
 * temporal-dead-zone ReferenceError, with the same message. */
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { symbolFieldBindingGroupOf, symbolFieldBindingSymbols, type ClassInfo } from "./lower-classes.js";
import {
  cycleEarlyBindings,
  isJsSourceFile,
  locOf,
  moduleEarlyBindings,
  type CycleEarlyBinding,
} from "../program.js";
import { unsupportedDiag } from "../../diagnostics/diagnostic.js";
import {
  BOOL,
  DYN,
  STRING,
  VOID,
  typeEquals,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrModule,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { everyStmt, mapExprChildren, mapStmtChildren } from "../../ir/traverse.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import { jsTypeTagIn } from "../tsc-codes.js";
import type { UsingMarker } from "./lower-stmts.js";

/** One flagged binding: its storage, its flag, and the module bodies whose
 * top-level code only runs after the declaration (no check needed). */
export interface CycleInitFlag {
  global: IrGlobal;
  flagId: string;
  name: string;
  /** The declaring module. */
  module: ts.SourceFile;
  settled: ReadonlySet<ts.SourceFile>;
  /** Local names other files import the binding under, by file name. */
  localNames?: ReadonlyMap<string, string>;
  /** True for a binding of an import cycle. A binding flagged only for its
   * own module's early calls is checked opportunistically: whatever cannot
   * be checked keeps the unchecked behavior instead of refusing. */
  cycle: boolean;
  /** A pointer-guarded binding declared without an initializer: its
   * declaration initializes it (to undefined, which the pointer cannot
   * hold), so the flag alone decides its writes (markUninitializedWrites). */
  uninitialized?: true;
  /** A class binding: its references are the class's own IR forms and the
   * static members it reaches, its own and its bases' (`global` is the flag
   * itself). */
  className?: string;
  /** The class and its base classes, whose `%C.static:` functions a static
   * member access through the class can name. */
  staticOwners?: readonly string[];
  staticGlobals?: ReadonlySet<string>;
  /** The source references to the class outside its own body, with the
   * local name each one spells (an import can rename the class; Node's
   * ReferenceError names that binding). Only IR built for one of them is
   * checked: compiler-generated dispatch (error property helpers,
   * prototype data, reflection) also names the class and must keep
   * working before the class statement ran. */
  references?: readonly ClassReference[];
}

/** A source reference to a flagged class and the local name it spells. */
interface ClassReference {
  loc: SrcLoc;
  name: string;
}

/** The static field storage of a flag without a class. */
const NO_STATIC_GLOBALS: ReadonlySet<string> = new Set();

/** The flags of a callee that names no flagged static owner. */
const NO_STATIC_FLAGS: readonly CycleInitFlag[] = [];

/** A JavaScript object binding a closure can read before its declaration
 * runs holds whatever its call initializer answered, which the lowering may
 * keep checked-dynamic: lowerVarDecl widens such a slot to DYN after it
 * lowers the call. A read lowered before the declaration would carry the
 * checker's object type and then disagree with the widened slot, so the
 * widening decision is taken here, before any read lowers. */
function widenEarlyCallStorage(global: IrGlobal, declaration: ts.Node | undefined): void {
  if (global.type.kind !== "object" && global.type.kind !== "record") return;
  if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return;
  if (declaration.type !== undefined || !declaration.initializer) return;
  if (!ts.isCallExpression(declaration.initializer)) return;
  const sf = ts.getSourceFileOfNode(declaration);
  if (!isJsSourceFile(sf)) return;
  const list = declaration.parent;
  const statement = list?.parent;
  if (jsTypeTagIn(declaration, statement?.pos ?? declaration.pos)) return;
  global.type = DYN;
}

/** Registers the initialization flags after global collection. Bindings
 * whose early access has no exact representation are refused: a `var`
 * (Node reads `undefined` there, but module storage only starts when the
 * declaring module's body starts), a binding without module storage, or
 * one with a use the lowering resolves from the binding's type (a
 * property key, a `typeof` operand). A class gets a flag like the
 * let/const bindings do — generic families included, and an `extends`
 * clause in another module checks it where that class statement runs. */
export function markCycleEarlyBindings(lowerer: Lowerer): void {
  const early = cycleEarlyBindings(
    lowerer.program,
    lowerer.entry,
    lowerer.moduleOrder,
    lowerer.forkTargets.length === 0 && lowerer.workerTargets.length === 0,
  );
  const refuse = (node: ts.Node, reason: string): void => {
    if (lowerer.remainder) return;
    lowerer.pushDiag(unsupportedDiag("SC1016", locOf(node), `circular imports (${reason})`));
  };
  // ECMAScript instantiates every module of the graph before any body
  // evaluates: a module `var` already holds undefined while the module it
  // belongs to has not been entered. A cycle lets a hoisted function run
  // before its own module's body does, and that function can read a var of
  // a module outside the cycle too (the exact rule below only names the
  // cycle's own bindings). When an exact cycle exists, widen every module
  // var slot so it can hold undefined; buildMain fills them all before the
  // entry %init runs, and each declaration site narrows/stores normally.
  // Acyclic programs keep their slots exactly as inferred.
  const widenedVarIds = new Set<string>();
  if (lowerer.program.analysis.exactCycleMembers.size > 0) {
    for (const globals of lowerer.varGlobalEntryInits.values()) {
      for (const global of globals) {
        const widened = lowerer.withUndefinedArmOf(global.type) ?? DYN;
        if (!typeEquals(widened, global.type)) {
          global.type = widened;
          widenedVarIds.add(global.id);
        }
      }
    }
  }
  for (const binding of early) {
    const where = `'${binding.name.text}' declared in ${binding.module.fileName} can be accessed before its declaration runs`;
    if (binding.kind === "var") {
      // ECMAScript hoists module `var` bindings and initializes them to
      // undefined at module linking time, before any module of the cycle
      // evaluates (§16.2.1.6.4): an early read observes undefined, and an
      // early write is an ordinary store. The slot must be able to hold
      // undefined for the whole program, and the declaring module's %init
      // fills it at entry (noteVarGlobalEntryInit already registered every
      // var global; the type settled by then decides the store).
      const global = lowerer.globalsBySymbol.get(binding.symbol);
      if (global === undefined) {
        refuse(binding.reference, `the var binding ${where}, and it has no module storage`);
        continue;
      }
      const widened = lowerer.withUndefinedArmOf(global.type) ?? DYN;
      if (!typeEquals(widened, global.type)) {
        global.type = widened;
        widenedVarIds.add(global.id);
      }
      continue;
    }
    if (binding.kind === "class") {
      // The class's references from code that can run before its
      // statement check its initialization flag: Node's ReferenceError
      // only when the class is actually reached early.
      // A class whose collection was deferred (a field type that only a
      // reference's retry admits) has no record yet. This check is such a
      // reference: the class registers now, or reports its own diagnostics
      // and is refused as a class, not as a cycle.
      const deferred = lowerer.deferredDiags.has(binding.symbol);
      if (deferred) lowerer.flushDeferred(binding.symbol);
      const info = lowerer.classBySymbol.get(binding.symbol);
      if (info !== undefined) {
        registerClassInitFlag(lowerer, binding, info, true);
        // Another module's `extends` clause reads the class value when
        // that module's class statement runs: the subclass's layout is
        // static, so the check goes at that statement (withClassInitFlag).
        const flag = lowerer.classInitFlags.get(info.def.name);
        if (flag !== undefined)
          for (const decl of earlyHeritageReferences(lowerer, binding)) {
            // A class EXPRESSION has no statement whose place the check can
            // take, so its heritage read keeps the fence.
            if (!ts.isClassDeclaration(decl)) {
              refuse(decl, `the class ${where}`);
              continue;
            }
            const checks = lowerer.heritageClassChecks.get(decl) ?? [];
            if (!checks.includes(flag)) checks.push(flag);
            lowerer.heritageClassChecks.set(decl, checks);
          }
      } else if (!deferred) {
        refuse(binding.reference, `the class ${where}`);
      }
      continue;
    }
    const global = lowerer.globalsBySymbol.get(binding.symbol);
    if (global === undefined) {
      // A binding the lowering resolves without storage (a promisified
      // library function: its calls lower directly). When every reference
      // to it is a call, each call checks a flag of its own first.
      if (binding.kind !== "lexical" || !registerCalledBindingFlag(lowerer, binding))
        refuse(binding.reference, `the binding ${where}, and it has no module storage to check`);
      continue;
    }
    // A use the lowering may resolve from the binding's type instead of its
    // storage (`typeof x`, a computed property key) still needs the flag:
    // the lowering of that use emits a storage read of the flagged global
    // (withCycleBindingRead, the class-layout check) so the TDZ check runs
    // at the expression's own position, exactly where Node throws.
    registerInitFlag(lowerer, binding, global, true);
  }
  if (widenedVarIds.size > 0) markCycleVarReturns(lowerer, widenedVarIds);
  // A class layout that evaluates a symbol-keyed member reads the module
  // global holding the symbol when the class statement runs. A cyclic global
  // gets its initialization check at that statement (withClassInitFlag),
  // exactly where Node evaluates the computed key; the immutable class
  // struct then uses the symbol the check admitted. The collection pass ran
  // before the flags existed, so the classes are scanned here.
  for (const info of lowerer.classes.values()) {
    const decl = info.decl;
    if (info.symbolFields === undefined || decl == null) continue;
    if (info.genericInstance !== undefined) continue;
    for (const identity of info.symbolFields.keys()) {
      // A subclass's map carries the base's entries: the base's declaration
      // evaluated those keys, and its own scan already checked them here. A
      // class that REDECLARES the identity evaluates its own key, though: that
      // key reads this class's binding, which can still be uninitialized in a
      // cycle, so its check belongs to this statement.
      if (
        info.base !== null &&
        info.base.symbolFields !== undefined &&
        info.base.symbolFields.has(identity) &&
        info.ownSymbolFields?.has(identity) !== true
      )
        continue;
      // A registry identity is a string, but each field still READ the binding
      // its own key spelled: an imported `Symbol.for` binding, or a class
      // whose static table holds it. Each of those bindings gets its TDZ check
      // at the class statement, as a symbol identity's does. The bindings are
      // the ones this class's fields read, never every binding of the entry:
      // that would put each one on every class that names the entry, and N
      // cyclic bindings with N classes then hold N² checks.
      let declared: readonly ts.Symbol[];
      if (typeof identity === "string") {
        const group = symbolFieldBindingGroupOf(info, identity);
        declared = group !== undefined ? symbolFieldBindingSymbols(group) : [];
      } else {
        declared = [identity];
      }
      for (const symbol of declared) {
        const global = lowerer.globalsBySymbol.get(symbol);
        if (global === undefined) continue;
        const flag = lowerer.cycleInitFlags.get(global.id);
        if (flag === undefined || !flag.cycle) continue;
        // One check per (class, flag): the string key is the flag's identity
        // here, so the dedupe is a Set lookup instead of a linear scan of the
        // class's checks on every computed key it declares.
        const key = `${info.def.name}\0${global.id}`;
        if (lowerer.cycleSymbolKeyChecks.has(key)) continue;
        const checks = lowerer.heritageClassChecks.get(decl) ?? [];
        checks.push(flag);
        lowerer.heritageClassChecks.set(decl, checks);
        lowerer.cycleSymbolKeyChecks.add(key);
      }
    }
  }
  // A module's own function declarations are callable before its later
  // bindings are declared. Only bindings that such early-running code can
  // read get a flag; the others keep their unchecked storage.
  for (const binding of moduleEarlyBindings(lowerer.program, lowerer.moduleOrder)) {
    if (binding.kind === "class") {
      const info = lowerer.classBySymbol.get(binding.symbol);
      if (info !== undefined) registerClassInitFlag(lowerer, binding, info, false);
      continue;
    }
    const global = lowerer.globalsBySymbol.get(binding.symbol);
    if (global !== undefined && binding.folded === undefined) {
      widenEarlyCallStorage(global, binding.symbol.valueDeclaration);
      registerInitFlag(lowerer, binding, global, false);
    }
  }
  // `let f: T;` with a pointer-guarded slot: once the declaration ran the
  // binding is initialized while the slot is still empty, so a write
  // checks the flag (where code can run before the declaration) instead of
  // the empty pointer. `f = () => f(...)` is the shape.
  for (const [id, entry] of lowerer.uninitializedLexicalGlobals) {
    const global = lowerer.globalsList.find((g) => g.id === id);
    if (global === undefined) continue;
    if (!lowerer.cycleInitFlags.has(id)) {
      registerInitFlag(
        lowerer,
        {
          symbol: entry.symbol,
          name: entry.name,
          kind: "lexical",
          module: entry.module,
          reference: entry.name,
          settled: new Set(),
        },
        global,
        false,
      );
    }
    lowerer.cycleInitFlags.get(id)!.uninitialized = true;
  }
}

/** A cycle binding with no module storage whose every reference is the
 * callee of a call (`const read = promisify(fs.readFile)` and `read(path)`
 * in the module's functions): the flag is set when the declaring statement
 * completed, and the IR of each call checks it before anything else of the
 * call runs, as Node reads the callee before the arguments. False when a
 * reference is in any other position: its IR has no one form to check. */
function registerCalledBindingFlag(lowerer: Lowerer, binding: CycleEarlyBinding): boolean {
  const stmt = declaringStatement(binding.name);
  if (stmt === null) return false;
  const declaration = binding.name.parent;
  const references: ClassReference[] = [];
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const names = classLocalNames(lowerer, sf, binding.symbol, binding.name.text, true);
    if (names.size === 0) continue;
    const identifiers = fileIdentifiers(lowerer, sf);
    for (const text of names) {
      for (const { node } of identifiers.get(text) ?? []) {
        if (within(node, declaration) || !resolvesTo(lowerer, node, binding.symbol, true)) continue;
        const parent = node.parent;
        // Import and export lists name the binding without reading it.
        if (
          parent !== undefined &&
          (ts.isImportSpecifier(parent) ||
            ts.isExportSpecifier(parent) ||
            ts.isImportClause(parent))
        )
          continue;
        if (parent === undefined || !ts.isCallExpression(parent) || parent.expression !== node)
          return false;
        references.push({ loc: locOf(parent), name: node.text });
      }
    }
  }
  const index = lowerer.calledBindingInitFlags.length;
  const flagId = `%g.called.${index}.${binding.name.text}%initialized`;
  const global: IrGlobal = { id: flagId, name: "%initialized", type: BOOL, mutable: true };
  lowerer.globalsList.push(global);
  const flag: CycleInitFlag = {
    global,
    flagId,
    name: binding.name.text,
    module: binding.module,
    settled: binding.settled,
    cycle: true,
    references,
  };
  lowerer.calledBindingInitFlags.push(flag);
  const list = lowerer.cycleInitDeclarations.get(stmt) ?? [];
  list.push(flag);
  lowerer.cycleInitDeclarations.set(stmt, list);
  return true;
}

/** The call of a storage-less binding that `loc`'s IR is, or undefined. */
function calledReference(flag: CycleInitFlag, loc: SrcLoc): ClassReference | undefined {
  return (flag.references ?? []).find(
    (r) => r.loc.file === loc.file && r.loc.start === loc.start && r.loc.end === loc.end,
  );
}

/** A class that its module's early-running code can reach before the class
 * statement ran: the flag is set once the definition (static initializers
 * included) completed, and every reference from code that can run earlier
 * checks it — `new`, static member access, the class value and
 * `instanceof`. */
function registerClassInitFlag(
  lowerer: Lowerer,
  binding: CycleEarlyBinding,
  info: ClassInfo,
  cycle: boolean,
): void {
  const className = info.def.name;
  if (lowerer.classInitFlags.has(className)) return;
  const flagId = `%g.class.${className}%initialized`;
  const global: IrGlobal = { id: flagId, name: "%initialized", type: BOOL, mutable: true };
  lowerer.globalsList.push(global);
  const staticOwners: string[] = [];
  const staticGlobals = new Set<string>();
  for (let c: ClassInfo | null = info; c; c = c.base) {
    staticOwners.push(c.def.name);
    for (const field of c.staticFields) staticGlobals.add(field.globalId);
  }
  lowerer.classInitFlags.set(className, {
    global,
    flagId,
    name: binding.name.text,
    module: binding.module,
    settled: binding.settled,
    cycle,
    className,
    staticOwners,
    staticGlobals,
    references: classReferences(lowerer, binding.symbol, binding.name, cycle),
  });
}

/** The classes, in modules that can run before `binding`'s class statement,
 * whose `extends` clause (or another heritage expression) reads the class
 * value. Node evaluates the clause when that class statement runs, so the
 * reference is a read of the binding at that point; the compiled subclass
 * is static, so its statement carries the initialization check. */
function earlyHeritageReferences(
  lowerer: Lowerer,
  binding: CycleEarlyBinding,
): ts.ClassLikeDeclaration[] {
  const declaration = binding.name.parent;
  const out: ts.ClassLikeDeclaration[] = [];
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile || binding.settled.has(sf)) continue;
    const names = classLocalNames(lowerer, sf, binding.symbol, binding.name.text, true);
    if (names.size === 0) continue;
    ts.walkPreorder(sf, (node) => {
      if (node === declaration) return "skip";
      // Only an `extends` clause is EVALUATED: an `implements` clause and a
      // heritage TYPE (`extends Base<C>`) name types, which Node erases, so
      // no read of the class happens there.
      if (!ts.isHeritageClause(node) || node.token !== ts.SyntaxKind.ExtendsKeyword)
        return undefined;
      let found = false;
      for (const base of node.types.nodes) {
        if (found) break;
        if (!ts.isExpressionWithTypeArguments(base)) continue;
        // The check runs BEFORE the statement's own expression, so it is
        // exact only where the heritage expression IS the read: a bare
        // identifier (parenthesized, asserted) or a namespace member. Any
        // other expression — a conditional, a call, a factory argument —
        // performs work first, which Node runs before it reaches the class;
        // pre-empting it with the ReferenceError would be a lie, so those
        // shapes keep their unchecked read. A type argument is erased and
        // never read at all.
        const reference = bareHeritageReference(base.expression);
        if (
          reference !== null &&
          names.has(reference.text) &&
          resolvesTo(lowerer, reference, binding.symbol, true)
        )
          found = true;
      }
      if (found) {
        const cls = enclosingClass7(node);
        // In the declaring module the statements run in source order: a
        // subclass below the declaration reads an initialized class.
        const after =
          sf === binding.module &&
          declaration !== undefined &&
          ts.tokenStartOfNode(cls ?? node) > ts.tokenStartOfNode(declaration);
        if (cls !== null && !after && !out.includes(cls)) out.push(cls);
      }
      return "skip";
    });
  }
  return out;
}

/** The identifier a heritage expression reads AS ITS WHOLE VALUE: the base
 * name, unwrapped from parentheses, assertions and non-null marks, or the
 * member of a namespace access (`ns.Base`). Null when the expression does
 * any work of its own first. */
function bareHeritageReference(
  expression: ts.Expression,
): ts.Identifier | ts.StringLiteralLike | null {
  let e: ts.Expression = expression;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isSatisfiesExpression(e)
    ) {
      e = e.expression;
      continue;
    }
    break;
  }
  if (ts.isIdentifier(e)) return e;
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) return e.name;
  // `dep["Base"]`: the member name is a string literal, and the value read
  // is the same namespace member the dotted form names.
  if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression))
    return e.argumentExpression;
  return null;
}

/** The class-like declaration a heritage clause belongs to. */
function enclosingClass7(node: ts.Node): ts.ClassLikeDeclaration | null {
  for (let p: ts.Node | undefined = node; p !== undefined; p = p.parent)
    if (ts.isClassLikeDeclaration(p)) return p;
  return null;
}

/** The identifiers of `sf` by text, each with its position in the file's
 * preorder walk: one walk per file serves every class's reference scan. */
function fileIdentifiers(
  lowerer: Lowerer,
  sf: ts.SourceFile,
): ReadonlyMap<string, readonly { order: number; node: ts.Identifier }[]> {
  const memo = lowerer.program.analysis.fileIdentifiers;
  const known = memo.get(sf);
  if (known !== undefined) return known;
  const byText = new Map<string, { order: number; node: ts.Identifier }[]>();
  let order = 0;
  ts.walkPreorder(sf, (node) => {
    order++;
    if (!ts.isIdentifier(node)) return undefined;
    const list = byText.get(node.text);
    if (list === undefined) byText.set(node.text, [{ order, node }]);
    else list.push({ order, node });
    return undefined;
  });
  memo.set(sf, byText);
  return byText;
}

/** Whether `node` lies inside `ancestor` (or is it): the reference scans
 * skip the class's own declaration. */
function within(node: ts.Node, ancestor: ts.Node | undefined): boolean {
  if (ancestor === undefined) return false;
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent)
    if (current === ancestor) return true;
  return false;
}

/** Whether `node` names `symbol`, through import aliases when `aliases`. */
function resolvesTo(
  lowerer: Lowerer,
  node: ts.Identifier | ts.StringLiteralLike,
  symbol: ts.Symbol,
  aliases: boolean,
): boolean {
  let referenced = lowerer.checker.getSymbolAtLocation(node);
  // A bracketed member's literal names the property of the receiver: ask the
  // element access and, failing that, the receiver's export table.
  const access = ts.isStringLiteralLike(node) ? node.parent : undefined;
  if (
    referenced === undefined &&
    access !== undefined &&
    ts.isElementAccessExpression(access) &&
    access.argumentExpression === node
  ) {
    referenced = lowerer.checker.getSymbolAtLocation(access);
    if (referenced === undefined) {
      let receiver = lowerer.checker.getSymbolAtLocation(access.expression);
      if (receiver !== undefined && receiver.flags & ts.SymbolFlags.Alias)
        receiver = lowerer.checker.getAliasedSymbol(receiver);
      referenced = receiver?.getExports().get(ts.escapedSymbolName(node.text));
    }
  }
  if (aliases && referenced !== undefined && referenced.flags & ts.SymbolFlags.Alias)
    referenced = lowerer.checker.getAliasedSymbol(referenced);
  return referenced === symbol;
}

/** The local names under which `sf` can spell the class: its declared name
 * (when the file's text contains it) and, with `aliases`, the local names
 * of the file's imports that resolve to it (`import { Sink as Alias }`, a
 * default import, a re-exported name). */
function classLocalNames(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  symbol: ts.Symbol,
  declared: string,
  aliases: boolean,
): Set<string> {
  const names = new Set<string>();
  if (ts.sourceTextIncludes(sf, declared)) names.add(declared);
  if (!aliases) return names;
  for (const statement of sf.statements.nodes) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    if (clause === undefined) continue;
    const locals: ts.Identifier[] = [];
    if (clause.name !== undefined) locals.push(clause.name);
    const bindings = clause.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings))
      for (const element of bindings.elements.nodes) locals.push(element.name);
    for (const local of locals)
      if (!names.has(local.text) && resolvesTo(lowerer, local, symbol, true)) names.add(local.text);
  }
  return names;
}

/** The source spans of the identifiers naming the class outside its own
 * declaration, in every program file. For a class of an import cycle that
 * includes other modules' import bindings; another module's references to a
 * class flagged only for its own module's early calls always run after the
 * class statement. */
function classReferences(
  lowerer: Lowerer,
  symbol: ts.Symbol,
  name: ts.Identifier,
  cycle: boolean,
): ClassReference[] {
  const declaration = name.parent;
  const out: ClassReference[] = [];
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    // Another module names the class through its import bindings, under
    // the class's name or a local one.
    const names = classLocalNames(lowerer, sf, symbol, name.text, cycle);
    if (names.size === 0) continue;
    // The file's identifiers under those names, in walk order.
    const identifiers = fileIdentifiers(lowerer, sf);
    const named: { order: number; node: ts.Identifier }[] = [];
    for (const text of names) for (const entry of identifiers.get(text) ?? []) named.push(entry);
    if (names.size > 1) named.sort((a, b) => a.order - b.order);
    for (const { node } of named)
      if (!within(node, declaration) && resolvesTo(lowerer, node, symbol, cycle))
        out.push({ loc: locOf(node), name: node.text });
  }
  return out;
}

/** The source reference to the flagged class that `loc`'s IR was built
 * for, or undefined. */
function coveredReference(flag: CycleInitFlag, loc: SrcLoc): ClassReference | undefined {
  return (flag.references ?? []).find(
    (r) => r.loc.file === loc.file && loc.start <= r.loc.start && r.loc.end <= loc.end,
  );
}

/** Whether `loc` is the IR of a source reference to the flagged class. */
function coversReference(flag: CycleInitFlag, loc: SrcLoc): boolean {
  return coveredReference(flag, loc) !== undefined;
}

/** The returned expressions the cycle-return widening has walked, in nodes,
 * since the last read. A nested function body is not walked (it cannot
 * forward the answer), so the count follows the code that runs at a return
 * and not the bodies nested inside it; a scaling test reads this count
 * instead of timing the compile. */
let cycleReturnWalk = 0;

/** The calls the cycle-return widening collected since the last read: its
 * answers, not the nodes it walked. A cache entry that copied a nested
 * function's answer into its own made a nest of N immediately-invoked
 * functions collect Θ(N²) calls; the entries hold their own calls and their
 * at-once callees instead, and only a query flattens them, once. */
let cycleReturnSymbols = 0;

/** The nodes the cycle-return widening walked since the last read. */
export function takeCycleReturnWalk(): number {
  const count = cycleReturnWalk;
  cycleReturnWalk = 0;
  return count;
}

/** The calls the cycle-return widening collected since the last read. */
export function takeCycleReturnSymbols(): number {
  const count = cycleReturnSymbols;
  cycleReturnSymbols = 0;
  return count;
}

/** The parent links the widening walked to find an anonymous function's named
 * caller since the last read. A scaling test reads this count. */
let cycleReturnAncestorSteps = 0;

/** The parent links the widening walked since the last read. */
export function takeCycleReturnAncestorSteps(): number {
  const count = cycleReturnAncestorSteps;
  cycleReturnAncestorSteps = 0;
  return count;
}

/** Marks every function whose body returns a read of a widened module `var`
 * — directly, or by calling a function already marked here (a forwarding
 * function). Before that var's declaration runs the slot holds Node's
 * undefined, so the function's result type admits it too (declaredReturnType
 * consults this set); a return that consumes the read (a template,
 * String(x)) keeps the type of what it builds. */
function markCycleVarReturns(lowerer: Lowerer, widenedIds: ReadonlySet<string>): void {
  const readsWidenedVar = (expr: ts.Expression): boolean => {
    const tested = withoutParenthesesTypeWrappers(expr);
    if (!ts.isIdentifier(tested)) return false;
    const symbol = lowerer.resolveValueSymbol(tested);
    const global = symbol === null ? undefined : lowerer.globalsBySymbol.get(symbol);
    return global !== undefined && widenedIds.has(global.id);
  };
  // Every function-like with a body; a constructor's result is its object,
  // not the returned value.
  const fns: ts.SignatureDeclaration[] = [];
  for (const sf of lowerer.program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    ts.walkPreorder(sf, (node) => {
      if (ts.isFunctionLike(node) && node.body !== undefined && !ts.isConstructorDeclaration(node))
        fns.push(node);
      return undefined;
    });
  }
  const marked = new Set<ts.SignatureDeclaration>();
  const markedSymbols = new Set<ts.Symbol>();
  const symbolOf = (node: ts.SignatureDeclaration): ts.Symbol | undefined => {
    const name = (node as ts.FunctionLikeDeclaration).name;
    if (name !== undefined) {
      const symbol = lowerer.checker.getSymbolAtLocation(name);
      if (symbol !== undefined) return symbol;
    }
    // `const f = () => …` / `const f = function () {…}`: the initializer's
    // signature is reached through the variable's symbol.
    const parent = node.parent;
    if (parent !== undefined && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
      return lowerer.checker.getSymbolAtLocation(parent.name);
    return undefined;
  };
  const returnValues = (node: ts.SignatureDeclaration): ts.Expression[] => {
    const body = (node as ts.FunctionLikeDeclaration).body;
    if (body === undefined) return [];
    if (!ts.isBlock(body)) return [body as ts.Expression];
    const values: ts.Expression[] = [];
    ts.walkPreorder(body, (inner) => {
      if (inner !== body && ts.isFunctionLike(inner)) return "skip";
      if (ts.isReturnStatement(inner) && inner.expression !== undefined)
        values.push(inner.expression);
      return undefined;
    });
    return values;
  };
  const queue: ts.SignatureDeclaration[] = [];
  /** The nearest function above each node that has a symbol, worked out once per
   * node. Every level of a nest of N immediately-invoked closures can answer the
   * early read, so every level asks for its caller: a chain walked per level is
   * N² parent steps, and one checker lookup per step. The answer is the same for
   * every node between a function and its nearest named ancestor, so the walk
   * fills each node it passes; a later ask stops at the first node already
   * filled. */
  const namedAncestorOf = new Map<ts.Node, ts.SignatureDeclaration | null>();
  const namedAncestor = (node: ts.Node): ts.SignatureDeclaration | undefined => {
    const trail: ts.Node[] = [];
    let found: ts.SignatureDeclaration | null = null;
    for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
      const cached = namedAncestorOf.get(parent);
      if (cached !== undefined) {
        found = cached;
        break;
      }
      trail.push(parent);
      if (ts.isFunctionLike(parent) && !ts.isConstructorDeclaration(parent)) {
        const candidate = parent as ts.SignatureDeclaration;
        if (symbolOf(candidate) !== undefined) {
          found = candidate;
          break;
        }
      }
    }
    for (const visited of trail) {
      namedAncestorOf.set(visited, found);
      cycleReturnAncestorSteps++;
    }
    return found ?? undefined;
  };
  const mark = (node: ts.SignatureDeclaration): void => {
    marked.add(node);
    const symbol = symbolOf(node);
    if (symbol !== undefined) {
      markedSymbols.add(symbol);
      return;
    }
    /* An anonymous function hands its answer to the function above it: an
     * immediately-invoked closure that returns the early read makes the
     * enclosing return answer the undefined too, so that function is marked
     * and its own declared return type widens. Reaching it through a call edge
     * is not possible — the edge would have to be keyed by a symbol the
     * closure does not have. */
    const enclosing = namedAncestor(node);
    if (enclosing !== undefined && !marked.has(enclosing)) {
      mark(enclosing);
      queue.push(enclosing);
    }
  };
  // A forwarding function answers what the function it calls answers:
  // `return readC()` returns the widened var's undefined too. The fixed point
  // runs as a worklist over inverted edges instead of a fresh body scan per
  // sweep: every body is walked once into `returns`, every call edge into
  // `callersOfSymbol` once, and propagation then visits each function and each
  // edge at most once — O(functions + edges) even for a reverse-ordered chain
  // of forwarders, where the sweep version was quadratic.
  const returns = new Map<ts.SignatureDeclaration, ts.Expression[]>();
  for (const node of fns) returns.set(node, returnValues(node));
  // A returned expression is walked for the calls it makes, but a nested
  // function body is not: it runs when that function is called, not when this
  // one returns, so it cannot forward this answer. Walking it made the cost of
  // one function's return the size of every body nested in it, and a program
  // of N such functions Θ(N·M). A nested function the expression calls at once
  // does run here, so its body is walked.
  const calledAtOnce = (fn: ts.Node): boolean => {
    let node = fn;
    for (;;) {
      const parent = node.parent;
      if (parent === undefined) return false;
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent)
      ) {
        node = parent;
        continue;
      }
      return ts.isCallExpression(parent) && parent.expression === node && !parent.questionDotToken;
    }
  };
  /** What one subtree calls itself: the call symbols its own nodes spell, and
   * the nested functions it invokes at once (their bodies run as part of this
   * return). The two lists stay apart so a nest of immediately-invoked
   * functions files each node's calls once: flattening a nested function's
   * answer into its caller copied the leaf calls once per level, Θ(N²) for a
   * nest of N. */
  interface DirectCalls {
    own: ts.Symbol[];
    nested: ts.Node[];
  }
  const bodyCalls = new Map<ts.Node, DirectCalls>();
  const directCalls = (root: ts.Node): DirectCalls => {
    const cached = bodyCalls.get(root);
    if (cached !== undefined) return cached;
    const found: DirectCalls = { own: [], nested: [] };
    bodyCalls.set(root, found);
    ts.walkPreorder(root, (node) => {
      cycleReturnWalk++;
      if (node !== root && ts.isFunctionLike(node)) {
        if (calledAtOnce(node)) found.nested.push(node);
        return "skip";
      }
      if (ts.isCallExpression(node)) {
        const callee = withoutParenthesesTypeWrappers(node.expression);
        if (ts.isIdentifier(callee)) {
          const symbol = lowerer.resolveValueSymbol(callee);
          if (symbol !== null) {
            cycleReturnSymbols++;
            found.own.push(symbol);
          }
        }
      }
      return undefined;
    });
    return found;
  };
  /** The calls a subtree makes, the bodies of the functions it invokes at once
   * included. Each subtree is read once (directCalls) and every nesting level
   * is read from its own entry, so a return holding a nest of N
   * immediately-invoked functions costs O(N) instead of Θ(N²): neither the
   * cache entry nor the answer copies a level below whole. */
  const callSymbolsOfSubtree = (root: ts.Node): ts.Symbol[] => {
    const symbols: ts.Symbol[] = [];
    const seen = new Set<ts.Node>();
    const pending: ts.Node[] = [root];
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      const found = directCalls(node);
      for (const symbol of found.own) {
        cycleReturnSymbols++;
        symbols.push(symbol);
      }
      for (const nested of found.nested) pending.push(nested);
    }
    return symbols;
  };
  const calledSymbolsOf = (expr: ts.Expression): ts.Symbol[] => callSymbolsOfSubtree(expr);
  // Only a function with a symbol can be an edge: the propagation is keyed by
  // the symbol a call names, so an anonymous function (the arrow an immediately
  // -invoked nest is built from) is reached through the return that calls it,
  // never through an edge of its own. Reading its answer anyway made every
  // level of a nest flatten the levels below it, Θ(N²) for a nest of N.
  const callersOfSymbol = new Map<ts.Symbol, ts.SignatureDeclaration[]>();
  for (const node of fns) {
    if (symbolOf(node) === undefined) continue;
    for (const value of returns.get(node)!) {
      for (const symbol of calledSymbolsOf(value)) {
        const callers = callersOfSymbol.get(symbol);
        if (callers === undefined) callersOfSymbol.set(symbol, [node]);
        else callers.push(node);
      }
    }
  }
  /** Whether a function's returns — or those of a function it invokes at
   * once — read the widened var. An anonymous immediately-invoked arrow has
   * no symbol, so it is never an edge in the graph: without this walk its
   * early read inside the closure narrowed back and the caller threw instead
   * of answering undefined. */
  /* Memoized per function: once the returns are collected an answer cannot
   * change, so a nest of N immediately-invoked functions costs N evaluations
   * in total instead of one walk of the whole nest per query. The entry is
   * written before descending so an immediately-invoked self-recursion (a
   * function that calls itself at once) terminates at its own `false`. */
  const widenedAtOnceAnswers = new Map<ts.Node, boolean>();
  const readsWidenedAtOnce = (node: ts.SignatureDeclaration): boolean => {
    const known = widenedAtOnceAnswers.get(node);
    if (known !== undefined) return known;
    widenedAtOnceAnswers.set(node, false);
    const values = returns.get(node) ?? returnValues(node);
    let answer = values.some(readsWidenedVar);
    if (!answer) {
      for (const value of values) {
        for (const nested of directCalls(value).nested) {
          if (ts.isFunctionLike(nested) && readsWidenedAtOnce(nested as ts.SignatureDeclaration)) {
            answer = true;
            break;
          }
        }
        if (answer) break;
      }
    }
    widenedAtOnceAnswers.set(node, answer);
    return answer;
  };
  for (const node of fns) {
    if (!readsWidenedAtOnce(node)) continue;
    mark(node);
    queue.push(node);
  }
  while (queue.length > 0) {
    const node = queue.pop()!;
    const symbol = symbolOf(node);
    if (symbol === undefined) continue;
    for (const caller of callersOfSymbol.get(symbol) ?? []) {
      if (marked.has(caller)) continue;
      mark(caller);
      queue.push(caller);
    }
  }
  for (const node of marked) {
    lowerer.cycleVarReturnWidening.add(node);
    // The signature was collected before the widening settled (the
    // collection pass runs before this one), so widen the cached call-site
    // result too; the function's own lowering reads it.
    const symbol = symbolOf(node);
    const signature = symbol === undefined ? undefined : lowerer.fnSigsBySymbol.get(symbol);
    if (signature !== undefined)
      signature.returnType =
        signature.returnType.kind === "promise"
          ? {
              ...signature.returnType,
              inner: lowerer.runtimeOptionalType(signature.returnType.inner),
            }
          : lowerer.runtimeOptionalType(signature.returnType);
  }
}

/** The storage READ of a flagged cycle binding that `expr` names, or null.
 * A lowering that would otherwise resolve an expression from its TYPE (a
 * folded computed property key) includes this read so the initialization
 * check lands at the expression's own position: Node throws the binding's
 * ReferenceError there. */
export function cycleBindingStorageRead(
  lowerer: Lowerer,
  expr: ts.Expression,
  loc: SrcLoc,
): IrExpr | null {
  if (lowerer.cycleInitFlags.size === 0) return null;
  const tested = withoutParenthesesTypeWrappers(expr);
  if (!ts.isIdentifier(tested)) return null;
  const symbol = lowerer.resolveValueSymbol(tested);
  const global = symbol === null ? undefined : lowerer.globalsBySymbol.get(symbol);
  if (global === undefined || !lowerer.cycleInitFlags.has(global.id)) return null;
  return { kind: "varRef", localId: global.id, type: global.type, loc };
}

/** The class statement's static initialization, followed by the store of
 * its initialization flag when it has one. A statement whose own `extends`
 * clause reads a flagged class checks that flag first — Node evaluates the
 * clause before everything else the statement runs. */
export function withClassInitFlag(lowerer: Lowerer, info: ClassInfo, stmts: IrStmt[]): IrStmt[] {
  const loc = info.decl ? locOf(info.decl) : (stmts[0]?.loc ?? { file: "", start: 0, end: 0 });
  // A decorated class evaluates its decorator factories before it reads the
  // heritage: its checks go inside that sequence (lowerClassDecoration),
  // not before it.
  const decorationsFirst =
    info.classDecorators !== undefined &&
    info.classDecorators.legacy !== true &&
    !info.classDecorators.poisoned &&
    info.classDecorators.shapes !== undefined;
  // A generic class's instantiations share the declaration; the family is
  // the class whose statement runs, so only it emits the checks.
  const checks =
    !decorationsFirst && info.decl != null && info.genericInstance === undefined
      ? lowerer.heritageClassChecks.get(info.decl)
      : undefined;
  const flag = lowerer.classInitFlags.get(info.def.name);
  if (checks === undefined && flag === undefined) return stmts;
  const body: IrStmt[] = [
    ...(checks ?? []).map((base) => classInitCheck(base, loc)),
    ...stmts,
    ...(flag === undefined ? [] : [setFlag(flag, loc)]),
  ];
  return [{ kind: "block", body, loc }];
}

/** The checks a class statement emits for the cycle classes its `extends`
 * clause reads, at `loc` (the statement). A decorated class calls this from
 * its decoration sequence, after the decorator factories Node evaluates
 * first; every other class gets them at the head of its statement
 * (withClassInitFlag). */
export function heritageChecksFor(
  lowerer: Lowerer,
  decl: ts.ClassLikeDeclaration,
  loc: SrcLoc,
): IrStmt[] {
  const checks = lowerer.heritageClassChecks.get(decl);
  return checks === undefined ? [] : checks.map((flag) => classInitCheck(flag, loc));
}

/** The check of a flagged class's initialization, throwing Node's
 * ReferenceError naming the reference's own spelling. */
function classInitCheck(flag: CycleInitFlag, loc: SrcLoc): IrStmt {
  const name = coveredReference(flag, loc)?.name ?? flag.name;
  return {
    kind: "exprStmt",
    expr: {
      kind: "intrinsic",
      name: "module.tdzCheck",
      args: [
        { kind: "varRef", localId: flag.flagId, type: BOOL, loc },
        { kind: "strLit", value: name, type: STRING, loc },
      ],
      type: VOID,
      loc,
    },
    loc,
  };
}

function registerInitFlag(
  lowerer: Lowerer,
  binding: CycleEarlyBinding,
  global: IrGlobal,
  cycle: boolean,
): void {
  if (lowerer.cycleInitFlags.has(global.id)) return;
  const flagId = `${global.id}%initialized`;
  lowerer.globalsList.push({ id: flagId, name: "%initialized", type: BOOL, mutable: true });
  global.initFlag = flagId;
  const flag: CycleInitFlag = {
    global,
    flagId,
    name: binding.name.text,
    module: binding.module,
    settled: binding.settled,
    ...(binding.localNames ? { localNames: binding.localNames } : {}),
    cycle,
  };
  lowerer.cycleInitFlags.set(global.id, flag);
  const stmt = declaringStatement(binding.name);
  if (stmt !== null) {
    const list = lowerer.cycleInitDeclarations.get(stmt) ?? [];
    list.push(flag);
    lowerer.cycleInitDeclarations.set(stmt, list);
  }
}

function declaringStatement(name: ts.Node): ts.Statement | null {
  for (let p: ts.Node | undefined = name.parent; p !== undefined; p = p.parent) {
    if (ts.isVariableStatement(p)) return p;
    if (ts.isSourceFile(p)) return null;
  }
  return null;
}

function setFlag(flag: CycleInitFlag, loc: SrcLoc): IrStmt {
  return {
    kind: "assign",
    localId: flag.flagId,
    value: { kind: "boolLit", value: true, type: BOOL, loc },
    loc,
  };
}

/** The store of a class's initialization flag, for a statement that must
 * expose the initialized binding before its trailing decoration calls
 * (legacy decorators run after the class definition): a decorator body that
 * reads a cycle module sees the class object, so the flag is already set. */
export function classInitFlagStore(
  lowerer: Lowerer,
  className: string,
  loc: SrcLoc,
): IrStmt | null {
  const flag = lowerer.classInitFlags.get(className);
  return flag === undefined ? null : setFlag(flag, loc);
}

export function withCycleInitFlags(
  lowerer: Lowerer,
  stmt: ts.Statement,
  lowered: IrStmt[],
  usingMarkers: UsingMarker[],
): IrStmt[] {
  const flags = lowerer.cycleInitDeclarations.get(stmt);
  if (flags === undefined) return lowered;
  const pending = new Map(flags.map((f) => [f.global.id, f] as const));
  const storesAfter: number[] = [];
  const place = (list: IrStmt[], trackStores: boolean): IrStmt[] => {
    const out: IrStmt[] = [];
    for (let index = 0; index < list.length; index++) {
      const s = list[index]!;
      if (pending.size === 0) {
        out.push(s);
        continue;
      }
      if (s.kind === "assign" && pending.has(s.localId)) {
        out.push({ ...s, initializes: true }, setFlag(pending.get(s.localId)!, s.loc));
        pending.delete(s.localId);
        if (trackStores) storesAfter.push(index);
        continue;
      }
      if (s.kind === "block") {
        out.push({ ...s, body: place(s.body, false) });
        continue;
      }
      out.push(s);
      // A store nested in another construct: the flag follows the construct.
      for (const [id, flag] of [...pending]) {
        let stores = false;
        let nested = false;
        everyStmt(s, {
          expr: (e) => {
            if (e.kind === "assignExpr" && e.localId === id) nested = true;
            return true;
          },
          stmt: (inner) => {
            if (inner.kind === "assign" && inner.localId === id) {
              (inner as { initializes?: true }).initializes = true;
              stores = true;
            }
            return true;
          },
        });
        if (nested && !flag.cycle) {
          // Unmarkable store of a same-module binding: keep it unchecked.
          lowerer.cycleInitFlags.delete(id);
        }
        // A destructured or compound declaration of a cycle binding stores
        // inside the statement's expression rather than in one top-level
        // `assign`; the flag is set right after the construct, still before
        // any statement that could run user code observes the binding.
        if (stores || nested) {
          out.push(setFlag(flag, s.loc));
          pending.delete(id);
          if (trackStores) storesAfter.push(index);
        }
      }
    }
    return out;
  };
  const out = place(lowered, true);
  const loc = locOf(stmt);
  for (const flag of pending.values()) out.push(setFlag(flag, loc));
  for (const marker of usingMarkers) {
    let inserted = 0;
    for (const index of storesAfter) if (index < marker.start) inserted++;
    marker.start += inserted;
  }
  return out;
}

/** Inserts the initialization checks into every function that can access a
 * flagged binding before its declaration ran: every function except the
 * %init bodies of settled modules, and in the declaring module's own %init
 * only the statements up to the one that sets the flag (earlier reads
 * there come from inlined callback bodies; tsc rejects direct ones). Reads
 * check before reading; writes check after evaluating the assigned value,
 * as PutValue does. A class is read where its reference evaluates: before
 * the arguments of `new K(...)` and `K.m(...)` and the value stored by
 * `K.x = v`, but after the left operand of `x instanceof K`. The
 * declaration's own store is never checked. */
export function checkCycleBindingAccesses(lowerer: Lowerer, mod: IrModule): void {
  if (
    lowerer.cycleInitFlags.size === 0 &&
    lowerer.classInitFlags.size === 0 &&
    lowerer.calledBindingInitFlags.length === 0
  )
    return;
  const fileOfInit = new Map<string, ts.SourceFile>();
  for (const [sf, name] of lowerer.initNameOf) fileOfInit.set(name, sf);
  // Most functions run early, so the flags, classes and statics they check
  // are the same for all of them: build that state once instead of copying
  // every flagged binding per function.
  const shared = sharedCycleChecks(lowerer);
  for (const fn of mod.functions) {
    if (fn.name.startsWith(GENERATED_CLASS_HELPER)) continue;
    rewriteFunction(lowerer, fn, fileOfInit.get(fn.name), shared);
  }
  markUninitializedWrites(lowerer, mod);
}

/** The check state of a function that can run before any declaration: every
 * flag applies. Class members omit their own class's flag, whose state the
 * class's creation sets; the maps without each class's flag are built on the
 * first function of that class and reused by the rest. */
interface SharedCycleChecks {
  active: Map<string, CycleInitFlag>;
  classes: Map<string, CycleInitFlag>;
  statics: Map<string, CycleInitFlag[]>;
  called: readonly CycleInitFlag[];
  /** The class names, and the first segments of any that carry a dot: a
   * function name's class is its text between the leading `%` and the first
   * `.`, which is the whole name for an ordinary class. */
  classNames: ReadonlySet<string>;
  dottedHeads: ReadonlySet<string>;
  withoutClass: Map<
    string,
    { classes: Map<string, CycleInitFlag>; statics: Map<string, CycleInitFlag[]> }
  >;
}

function sharedCycleChecks(lowerer: Lowerer): SharedCycleChecks {
  const classes = new Map<string, CycleInitFlag>();
  const statics = new Map<string, CycleInitFlag[]>();
  for (const [className, flag] of lowerer.classInitFlags) {
    classes.set(className, flag);
    for (const id of flag.staticGlobals ?? NO_STATIC_GLOBALS)
      statics.set(id, [...(statics.get(id) ?? []), flag]);
  }
  const classNames = new Set<string>();
  const dottedHeads = new Set<string>();
  for (const name of lowerer.classInitFlags.keys()) {
    classNames.add(name);
    const dot = name.indexOf(".");
    if (dot > 0) dottedHeads.add(name.slice(0, dot));
  }
  return {
    active: lowerer.cycleInitFlags,
    classes,
    statics,
    called: lowerer.calledBindingInitFlags,
    classNames,
    dottedHeads,
    withoutClass: new Map(),
  };
}

/** The classes whose member function `fnName` is: the class itself, and a
 * dotted class name it is also a prefix of, as the per-function filter
 * (startsWith(`%$class.`)) would exclude both. */
function owningClasses(shared: SharedCycleChecks, fnName: string): string[] {
  if (!fnName.startsWith("%")) return [];
  const dot = fnName.indexOf(".", 1);
  if (dot < 0) return [];
  const head = fnName.slice(1, dot);
  const owners: string[] = [];
  if (shared.classNames.has(head)) owners.push(head);
  if (shared.dottedHeads.has(head)) {
    for (const name of shared.classNames) {
      if (name !== head && fnName.startsWith(`%${name}.`)) owners.push(name);
    }
  }
  return owners;
}

function classChecksWithout(
  shared: SharedCycleChecks,
  owners: readonly string[],
): { classes: Map<string, CycleInitFlag>; statics: Map<string, CycleInitFlag[]> } {
  const key = owners.join("\0");
  const cached = shared.withoutClass.get(key);
  if (cached !== undefined) return cached;
  const excluded = new Set<CycleInitFlag>();
  for (const name of owners) {
    const flag = shared.classes.get(name);
    if (flag !== undefined) excluded.add(flag);
  }
  const classes = new Map(shared.classes);
  for (const name of owners) classes.delete(name);
  const statics = new Map<string, CycleInitFlag[]>();
  for (const [id, flags] of shared.statics) {
    const rest = flags.filter((flag) => !excluded.has(flag));
    if (rest.length > 0) statics.set(id, rest);
  }
  const entry = { classes, statics };
  shared.withoutClass.set(key, entry);
  return entry;
}

/** The helpers class dispatch and class reflection generate
 * (class-dynamic-dispatch.ts, class-static-tables.ts): their IR is the
 * compiler's, not the program's, and carries the location of the class
 * declaration it derives from, which contains every reference that
 * declaration makes. Matching those locations against source references
 * would check a class the helper never reads (the static table of a class
 * whose getter names a subclass, guarded on the subclass). The source
 * references that reach a helper are checked where they are. */
const GENERATED_CLASS_HELPER = "%dyn.class.";

/** Writes to a binding declared without an initializer that run after its
 * declaration store into an initialized binding whose slot may still be
 * empty: the pointer guard must not refuse them. Writes that can run
 * earlier carry the flag check rewriteFunction inserted. An assignment in
 * expression position (`(f = v)`) becomes an initializing `assign` whose
 * value a temp holds and yields. */
function markUninitializedWrites(lowerer: Lowerer, mod: IrModule): void {
  const ids = new Set<string>();
  for (const [id, flag] of lowerer.cycleInitFlags) if (flag.uninitialized) ids.add(id);
  if (ids.size === 0) return;
  const mark = (s: IrStmt): IrStmt =>
    s.kind === "assign" && !s.initializes && ids.has(s.localId) ? { ...s, initializes: true } : s;
  /** Whether `body` holds a write to one of the bindings, which is what the
   * walk below marks; a function without one keeps its nodes as they are. */
  const marks = (body: readonly IrStmt[]): boolean => {
    let found = false;
    const expr = (e: IrExpr): boolean => {
      if (found) return false;
      if (e.kind === "assignExpr" && ids.has(e.localId)) found = true;
      return !found;
    };
    const stmt = (s: IrStmt): boolean => {
      if (found) return false;
      if (s.kind === "assign" && !s.initializes && ids.has(s.localId)) found = true;
      return !found;
    };
    for (const statement of body) {
      everyStmt(statement, { expr, stmt });
      if (found) return true;
    }
    return false;
  };
  for (const fn of mod.functions) {
    if (!marks(fn.body)) continue;
    let temps = 0;
    const markExpr = (e: IrExpr): IrExpr => {
      if (e.kind !== "assignExpr" || !ids.has(e.localId)) return e;
      const t = `%uninitWrite.${temps++}`;
      fn.locals.push({ id: t, name: "%uninitWrite", type: e.value.type, mutable: false });
      const value: IrExpr = { kind: "varRef", localId: t, type: e.value.type, loc: e.loc };
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: t, init: e.value, loc: e.loc },
          { kind: "assign", localId: e.localId, value, initializes: true, loc: e.loc },
        ],
        result: value,
        type: e.type,
        loc: e.loc,
      };
    };
    const rewriteExpr = (e: IrExpr): IrExpr =>
      markExpr(mapExprChildren(e, rewriteExpr, rewriteStmt));
    const rewriteStmt = (s: IrStmt): IrStmt => mark(mapStmtChildren(s, rewriteExpr, rewriteStmt));
    fn.body = fn.body.map(rewriteStmt);
  }
}

function rewriteFunction(
  lowerer: Lowerer,
  fn: IrFunction,
  initOf: ts.SourceFile | undefined,
  shared: SharedCycleChecks,
): void {
  let active: Map<string, CycleInitFlag>;
  let classes: Map<string, CycleInitFlag>;
  let statics: Map<string, CycleInitFlag[]>;
  let called: readonly CycleInitFlag[];
  if (initOf === undefined) {
    // Every function that is not a module %init runs early: reuse the state
    // built once for the pass. A class's own members run only once the class
    // exists, or inside its own definition, where the inner binding is
    // initialized, so they omit their class's flag and its static storage.
    const owners = owningClasses(shared, fn.name);
    const filtered = owners.length === 0 ? null : classChecksWithout(shared, owners);
    active = shared.active;
    classes = filtered === null ? shared.classes : filtered.classes;
    statics = filtered === null ? shared.statics : filtered.statics;
    called = shared.called;
  } else {
    const runsEarly = (flag: CycleInitFlag): boolean =>
      initOf === flag.module || !flag.settled.has(initOf);
    active = new Map<string, CycleInitFlag>();
    for (const [id, flag] of lowerer.cycleInitFlags) {
      if (runsEarly(flag)) active.set(id, flag);
    }
    // Classes, by name, and the static field storage each reaches (a base
    // class's statics through a subclass too). A class's own members run
    // only once the class exists, or inside its own definition, where the
    // inner binding is initialized.
    const ownClasses = new Map<string, CycleInitFlag>();
    const ownStatics = new Map<string, CycleInitFlag[]>();
    for (const [className, flag] of lowerer.classInitFlags) {
      if (!runsEarly(flag) || fn.name.startsWith(`%${className}.`)) continue;
      ownClasses.set(className, flag);
      for (const id of flag.staticGlobals ?? NO_STATIC_GLOBALS)
        ownStatics.set(id, [...(ownStatics.get(id) ?? []), flag]);
    }
    classes = ownClasses;
    statics = ownStatics;
    // Bindings without storage, by the calls that name them.
    called = lowerer.calledBindingInitFlags.filter(runsEarly);
  }
  if (active.size === 0 && classes.size === 0 && called.length === 0) return;
  const flagOf = (localId: string, loc: SrcLoc): CycleInitFlag | undefined =>
    active.get(localId) ?? statics.get(localId)?.find((flag) => coversReference(flag, loc));
  // Calls and static-method reads are the common nodes: index the flagged
  // classes by the callee they name, once, instead of scanning every class
  // per node (`%<owner>.static:<name>` and the dispatch helper's instanceof
  // call). The scan costs O(nodes × classes) on a large program. A static
  // method a subclass inherits is named by every flagged class whose owner
  // list holds the base, so the index keeps all of them in class order:
  // which one covers a reference depends on the reference's location.
  const staticOwnerFlags = new Map<string, CycleInitFlag[]>();
  const instanceofFlag = new Map<string, CycleInitFlag>();
  for (const [className, flag] of classes) {
    for (const owner of flag.staticOwners ?? []) {
      const flags = staticOwnerFlags.get(owner);
      if (flags === undefined) staticOwnerFlags.set(owner, [flag]);
      else flags.push(flag);
    }
    instanceofFlag.set(`%dyn.class.instanceof:${className}`, flag);
  }
  const staticFlagsOf = (fnName: string): readonly CycleInitFlag[] => {
    if (!fnName.startsWith("%")) return NO_STATIC_FLAGS;
    const marker = fnName.indexOf(".static:");
    return marker > 1
      ? (staticOwnerFlags.get(fnName.slice(1, marker)) ?? NO_STATIC_FLAGS)
      : NO_STATIC_FLAGS;
  };
  // A generic class's instantiations (`Box%<hex>`) are the class values
  // that construction and `instanceof` name; the binding the program reads
  // is the family (`Box`), which owns the initialization state.
  const familyFlagOf = (className: string): CycleInitFlag | undefined => {
    for (const [name, flag] of classes) {
      if (
        className.length > name.length &&
        className.startsWith(name) &&
        className[name.length] === "%"
      )
        return flag;
    }
    return undefined;
  };
  const classFlagOf = (e: IrExpr): CycleInitFlag | undefined => {
    if (classes.size === 0) return undefined;
    switch (e.kind) {
      case "new":
      case "classRef":
      case "instanceOf":
      case "caughtCheck": {
        const flag = classes.get(e.className) ?? familyFlagOf(e.className);
        return flag !== undefined && coversReference(flag, e.loc) ? flag : undefined;
      }
      case "call": {
        const instance = instanceofFlag.get(e.callee);
        if (instance !== undefined && coversReference(instance, e.loc)) return instance;
        for (const flag of staticFlagsOf(e.callee)) if (coversReference(flag, e.loc)) return flag;
        return undefined;
      }
      case "closure": {
        // A static method read as a value (`const f = K.m`) reads K.
        for (const flag of staticFlagsOf(e.fnName)) if (coversReference(flag, e.loc)) return flag;
        return undefined;
      }
      default:
        return undefined;
    }
  };
  // The storage-less bindings' call references, by source location, so the
  // walk asks a map instead of scanning every such binding per node.
  const calledAt = new Map<string, Map<number, { end: number; flag: CycleInitFlag }[]>>();
  for (const flag of called)
    for (const reference of flag.references ?? []) {
      let byStart = calledAt.get(reference.loc.file);
      if (byStart === undefined) {
        byStart = new Map();
        calledAt.set(reference.loc.file, byStart);
      }
      const entry = { end: reference.loc.end, flag };
      const list = byStart.get(reference.loc.start);
      if (list === undefined) byStart.set(reference.loc.start, [entry]);
      else list.push(entry);
    }
  const calledFlagAt = (loc: SrcLoc): CycleInitFlag | undefined => {
    const list = calledAt.get(loc.file)?.get(loc.start);
    if (list === undefined) return undefined;
    for (const entry of list) if (entry.end === loc.end) return entry.flag;
    return undefined;
  };
  // Most functions name no flagged binding: the walk below only asks whether
  // one node would be rewritten, and stops at the first that would, so a
  // function that holds none keeps its nodes as they are (rebuilt, they
  // would be identical).
  const wouldRewrite = (): boolean => {
    let found = false;
    const expr = (e: IrExpr): boolean => {
      if (found) return false;
      if (
        classFlagOf(e) !== undefined ||
        calledFlagAt(e.loc) !== undefined ||
        ((e.kind === "varRef" || e.kind === "incDec" || e.kind === "assignExpr") &&
          flagOf(e.localId, e.loc) !== undefined)
      ) {
        found = true;
        return false;
      }
      return true;
    };
    const stmt = (s: IrStmt): boolean => {
      if (found) return false;
      if (s.kind === "assign" && !s.initializes && flagOf(s.localId, s.loc) !== undefined) {
        found = true;
        return false;
      }
      return true;
    };
    for (const statement of fn.body) {
      everyStmt(statement, { expr, stmt });
      if (found) return true;
    }
    return false;
  };
  if (!wouldRewrite()) return;
  let temps = 0;
  const check = (flag: CycleInitFlag, loc: SrcLoc): IrStmt => {
    // Node's ReferenceError names the binding the reference spells.
    const name =
      flag.className !== undefined
        ? (coveredReference(flag, loc)?.name ?? flag.name)
        : (calledReference(flag, loc)?.name ?? flag.localNames?.get(loc.file) ?? flag.name);
    const expr: IrExpr = {
      kind: "intrinsic",
      name: "module.tdzCheck",
      args: [
        { kind: "varRef", localId: flag.flagId, type: BOOL, loc },
        { kind: "strLit", value: name, type: STRING, loc },
      ],
      type: VOID,
      loc,
    };
    return { kind: "exprStmt", expr, loc };
  };
  const temp = (type: IrType): string => {
    const id = `%cycleInit.${temps++}`;
    fn.locals.push({ id, name: "%cycleInit", type, mutable: false });
    return id;
  };
  // Post-order: children are rewritten before their parent is wrapped, so
  // a wrapper is never visited again. (No identity set: compiled code
  // cannot key weak collections by IR records.)
  const wrap = {
    expr: (e: IrExpr): IrExpr => {
      const classFlag = classFlagOf(e);
      if (classFlag !== undefined) {
        // `x instanceof K` evaluates x before it reads K; `new K(...)` and
        // `K.m(...)` read K before their arguments.
        const left =
          e.kind === "instanceOf" || e.kind === "caughtCheck"
            ? e.value
            : e.kind === "call" && e.callee.startsWith("%dyn.class.instanceof:")
              ? e.args[0]
              : undefined;
        if (left === undefined || left.kind === "varRef")
          return {
            kind: "seqExpr",
            stmts: [check(classFlag, e.loc)],
            result: e,
            type: e.type,
            loc: e.loc,
          };
        const t = temp(left.type);
        const value: IrExpr = { kind: "varRef", localId: t, type: left.type, loc: left.loc };
        const test: IrExpr =
          e.kind === "call"
            ? { ...e, args: [value, ...e.args.slice(1)] }
            : e.kind === "instanceOf" || e.kind === "caughtCheck"
              ? { ...e, value }
              : e;
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: t, init: left, loc: left.loc },
            check(classFlag, e.loc),
          ],
          result: test,
          type: e.type,
          loc: e.loc,
        };
      }
      // The IR of a call of a storage-less binding: the callee is read
      // before the arguments, so the check comes first.
      const calledFlag = calledFlagAt(e.loc);
      if (calledFlag !== undefined)
        return {
          kind: "seqExpr",
          stmts: [check(calledFlag, e.loc)],
          result: e,
          type: e.type,
          loc: e.loc,
        };
      if (e.kind !== "varRef" && e.kind !== "incDec" && e.kind !== "assignExpr") return e;
      const flag = flagOf(e.localId, e.loc);
      if (flag === undefined) return e;
      // `K.x = v` reads K before it evaluates v.
      if (e.kind === "assignExpr" && flag.className === undefined) {
        const t = temp(e.value.type);
        const value: IrExpr = { kind: "varRef", localId: t, type: e.value.type, loc: e.loc };
        const write: IrExpr = { ...e, value };
        return {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: t, init: e.value, loc: e.loc }, check(flag, e.loc)],
          result: write,
          type: e.type,
          loc: e.loc,
        };
      }
      return { kind: "seqExpr", stmts: [check(flag, e.loc)], result: e, type: e.type, loc: e.loc };
    },
    stmt: (s: IrStmt): IrStmt => {
      if (s.kind !== "assign" || s.initializes) return s;
      const flag = flagOf(s.localId, s.loc);
      if (flag === undefined) return s;
      // `K.x = v` reads K before it evaluates v.
      if (flag.className !== undefined)
        return { kind: "block", body: [check(flag, s.loc), s], loc: s.loc };
      const t = temp(s.value.type);
      const write: IrStmt = {
        kind: "assign",
        localId: s.localId,
        value: { kind: "varRef", localId: t, type: s.value.type, loc: s.loc },
        ...(flag.uninitialized ? { initializes: true as const } : {}),
        loc: s.loc,
      };
      return {
        kind: "block",
        body: [
          { kind: "varDecl", localId: t, init: s.value, loc: s.loc },
          check(flag, s.loc),
          write,
        ],
        loc: s.loc,
      };
    },
  };
  const rewriteExpr = (e: IrExpr): IrExpr =>
    wrap.expr(mapExprChildren(e, rewriteExpr, rewriteStmt));
  const rewriteStmt = (s: IrStmt): IrStmt =>
    wrap.stmt(mapStmtChildren(s, rewriteExpr, rewriteStmt));
  const rewriteList = (list: IrStmt[]): IrStmt[] => list.map(rewriteStmt);
  if (initOf === undefined) {
    fn.body = rewriteList(fn.body);
    return;
  }
  // A module %init: its own bindings stop needing checks once the
  // top-level statement setting their flag completed.
  const setsFlag = (s: IrStmt, flag: CycleInitFlag): boolean =>
    !everyStmt(s, {
      expr: () => true,
      stmt: (inner) => !(inner.kind === "assign" && inner.localId === flag.flagId),
    });
  fn.body = fn.body.map((s) => {
    if (active.size === 0 && classes.size === 0 && called.length === 0) return s;
    // A class statement's own static initialization sees the inner
    // binding: its flag stops applying before that statement.
    for (const [className, flag] of [...classes]) {
      if (flag.module !== initOf || !setsFlag(s, flag)) continue;
      classes.delete(className);
      for (const id of flag.staticGlobals ?? NO_STATIC_GLOBALS) {
        const rest = statics.get(id)!.filter((other) => other !== flag);
        if (rest.length > 0) statics.set(id, rest);
        else statics.delete(id);
      }
    }
    const out = rewriteStmt(s);
    for (const [id, flag] of [...active]) {
      if (flag.module !== initOf) continue;
      if (setsFlag(out, flag)) active.delete(id);
    }
    return out;
  });
}

/** Class layouts that read module storage directly (an evaluated heritage
 * value, a symbol-keyed field) bypass the checks: refuse when that storage
 * is a flagged import-cycle binding, and leave a same-module binding
 * unchecked. */
export function refuseUncheckedCycleReads(
  lowerer: Lowerer,
  classes: readonly {
    name: string;
    baseValueGlobal?: string;
    symbolFields?: readonly ({ globalId: string } | { wellKnown: string } | { registry: string })[];
  }[],
): void {
  if (lowerer.cycleInitFlags.size === 0) return;
  for (const cls of classes) {
    // A symbol-keyed member whose global the class statement now checks
    // (markCycleEarlyBindings registered it) is safe: the layout reads the
    // symbol only at that statement's checked position.
    const ids = [
      cls.baseValueGlobal,
      ...(cls.symbolFields ?? []).flatMap((f) =>
        "globalId" in f && !lowerer.cycleSymbolKeyChecks.has(`${cls.name}\0${f.globalId}`)
          ? [f.globalId]
          : [],
      ),
    ];
    for (const id of ids) {
      const flag = id === undefined ? undefined : lowerer.cycleInitFlags.get(id);
      if (flag === undefined) continue;
      if (!flag.cycle) {
        // A same-module binding whose storage a class layout reads keeps
        // the unchecked behavior: no check, and no refusal.
        lowerer.cycleInitFlags.delete(id!);
        continue;
      }
      if (lowerer.remainder) continue;
      const loc = flag.global.source?.loc ?? { file: lowerer.entry.fileName, start: 0, end: 0 };
      lowerer.pushDiag(
        unsupportedDiag(
          "SC1016",
          loc,
          `circular imports (the class layout reads '${flag.name}' directly, before an initialization check can run)`,
        ),
      );
    }
  }
}
