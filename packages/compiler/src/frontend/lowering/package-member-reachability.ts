/* Which members of a package record type the program's reachable code reads.
 *
 * A package's interfaces describe the whole surface its values have; a
 * program that compiles against them uses a few members of each. Mapping a
 * package record's full surface walks every member's type, and a fluent
 * wrapper family (`optional(): ZodOptional<this>`, `array(): ZodArray<this>`,
 * …) is an unbounded fan-out of checker instantiations: zod 4.6.7's
 * `stringbool` type reaches 227,549 distinct types before the type walk's
 * step budget stops the build (SC2016).
 *
 * This analysis answers, per instantiated checker type, which member names
 * reached code reads — directly, through destructuring, `in`, reflection, or
 * through a value flow from the place the program holds — so the mapper can
 * map only those and leave the rest out of the record's compiled shape. It
 * computes before any lowering, from the AST and the checker alone (no
 * mapType call, no lowering state), and only for programs that load a
 * package file at all.
 *
 * Reachability gates the walk: user code is walked in full; package code is
 * walked at its top level and at the functions its reachable members name,
 * so an unused package method never demands anything.
 *
 * The answer must be conservative in one direction: a member the program
 * reads must never be omitted. Widening triggers (whole-object observation,
 * dynamic keys, escapes to unknown/any, island crossings) turn a narrowed
 * type into "all", so the mapper then maps the full shape exactly as before.
 * Where the analysis cannot decide, it widens — never narrows. */

import * as ts from "../ts7/adapter.js";
import { isDeclBoundaryFile } from "../decl-projection.js";
import { isJsSourceFile } from "../program.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import { isProvenanceSourceFile } from "../provenance-registry.js";
import { isInstalledPackagePath } from "../resolve.js";
import { workspacePackageOfPath } from "../workspace-registry.js";
import type { SrcLoc } from "../../ir/ir.js";

/** Why a whole package record is demanded (every member of it). */
export type WholeObjectReason =
  | "dynamic-key-access"
  | "computed-destructure"
  | "object-rest"
  | "dynamic-in"
  | "object-spread"
  | "for-in"
  | "object-reflection"
  | "json-stringify"
  | "inspect"
  | "structured-clone"
  | "escape-to-dynamic"
  | "library-export"
  | "package-call";

/** A non-regular self-embedding demand cycle: the demand grew through the
 * same member at another instantiation, so no finite shape covers it. */
export interface PackageMemberCycle {
  member: string;
  repeatedTarget: string;
  site: SrcLoc | null;
}

export type PackageMemberDemand =
  | { kind: "all"; reason: WholeObjectReason; site: SrcLoc | null }
  | { kind: "subset"; members: ReadonlySet<string> }
  | ({ kind: "cycle" } & PackageMemberCycle);

/** The most flow edges one demand propagates through before the analysis
 * stops and calls it a self-embedding cycle. */
const MAX_FLOW_INDUCTION_DEPTH = 16;
/** The (edge, member) carries demand re-propagation may take before the
 * analysis gives up and keeps every member (SCRIPTC_PACKAGE_MEMBER_BUDGET
 * lowers it for tests). */
/** The most types one analysis walks before it keeps every member: a larger
 * program's demand propagation is not bounded by a useful budget. */
const MAX_ANALYSIS_TYPES = 20_000;
function flowWorkBudget(): number {
  const text = process.env["SCRIPTC_PACKAGE_MEMBER_BUDGET"];
  const parsed = text === undefined ? NaN : Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 500_000;
}
/** The most literal keys an element access or `in` may enumerate. */
const MAX_LITERAL_KEYS = 64;
/** The most rounds of fixpoint + deferred-method waking. */
const MAX_ROUNDS = 8;

const locOf = (node: ts.Node): SrcLoc => {
  const sf = ts.getSourceFileOfNode(node);
  return { file: sf.fileName, start: node.pos, end: node.end };
};

/** Whether a source file is package code for this analysis: an installed
 * package's declaration or source file, a provenance source tree file, or a
 * workspace package's file — never the standard library and never the
 * declaration boundary's generated types. */
export function isPackageFile(
  sf: ts.SourceFile,
  isStdlibFile: (sf: ts.SourceFile) => boolean,
): boolean {
  if (isStdlibFile(sf)) return false;
  if (isDeclBoundaryFile(sf.fileName)) return false;
  return (
    isProvenanceSourceFile(sf.fileName) ||
    isInstalledPackagePath(sf.fileName) ||
    workspacePackageOfPath(sf.fileName) !== null
  );
}

interface FlowEdge {
  from: ts.Type;
  to: ts.Type;
  depth: number;
}

interface DemandState {
  /** type id -> demanded member names. */
  readonly demands: Map<number, Set<string>>;
  /** type id -> the whole record is demanded. */
  readonly whole: Map<number, { reason: WholeObjectReason; site: SrcLoc | null }>;
  /** type id -> the demand grew through a non-regular self-embedding. */
  readonly cycles: Map<number, PackageMemberCycle>;
  /** Every type the analysis saw, by id. */
  readonly types: Map<number, ts.Type>;
  /** type id -> its package-declared property names (cached). */
  readonly packageProps: Map<number, Set<string> | null>;
  /** Flow edges still to process. */
  pendingFlows: FlowEdge[];
}

/** The analysis's answer, queried by the mapper. */
export class PackageMemberReachability {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly isStdlibFile: (sf: ts.SourceFile) => boolean,
    private readonly state: DemandState,
  ) {}

  /** The demand of `type`, or null when the type carries no package-declared
   * properties (nothing to narrow). */
  demandFor(type: ts.Type): PackageMemberDemand | null {
    const id = (type as { id?: number }).id;
    if (id === undefined) return null;
    const cycle = this.state.cycles.get(id);
    if (cycle !== undefined) return { kind: "cycle", ...cycle };
    if (this.packagePropertyNames(type) === null) return null;
    const all = this.state.whole.get(id);
    if (all !== undefined) return { kind: "all", reason: all.reason, site: all.site };
    return { kind: "subset", members: this.state.demands.get(id) ?? new Set() };
  }

  /** True when `prop` is declared only by package files (or is a synthesized
   * member of a package-declared mapped type). */
  /** A stable digest of every answer, for SCRIPTC_LOWERING_FACTS_VERIFY. */
  digest(): string {
    const parts: string[] = [];
    for (const [id, members] of [...this.state.demands].sort((a, b) => a[0] - b[0]))
      parts.push(`d${id}:${[...members].sort().join(",")}`);
    for (const [id, whole] of [...this.state.whole].sort((a, b) => a[0] - b[0]))
      parts.push(`a${id}:${whole.reason}`);
    for (const [id, cycle] of [...this.state.cycles].sort((a, b) => a[0] - b[0]))
      parts.push(`c${id}:${cycle.member}:${cycle.repeatedTarget}`);
    return parts.join("|");
  }

  isPackageProperty(prop: ts.Symbol, owner: ts.Type): boolean {
    const declarations = prop.declarations;
    if (declarations.length > 0)
      return declarations.every((d) => isPackageFile(ts.getSourceFileOfNode(d), this.isStdlibFile));
    const sym = owner.getAliasSymbol() ?? owner.getSymbol();
    const ownerDecls = sym?.declarations ?? [];
    return (
      ownerDecls.length > 0 &&
      ownerDecls.every((d) => isPackageFile(ts.getSourceFileOfNode(d), this.isStdlibFile))
    );
  }

  /** The package-declared own property names of `type`, or null when the
   * type has none (or every property is program-declared). */
  packagePropertyNames(type: ts.Type): Set<string> | null {
    const id = (type as { id?: number }).id;
    if (id === undefined) return null;
    const known = this.state.packageProps.get(id);
    if (known !== undefined) return known;
    let names: Set<string> | null = null;
    // Only a type DECLARED by package code (an interface, alias or class in
    // a package file) is narrowed. A fresh object-literal type spelled
    // inside a package file is the package's own value shape: the program
    // constructs it and the compiled literal must keep every member.
    const symbol = type.getAliasSymbol() ?? type.getSymbol();
    const declarations = symbol?.declarations ?? [];
    // Only a package's SOURCE declares records the compiler lowers: a .d.ts
    // types a JavaScript body the analysis does not read, so those records
    // keep their whole shape.
    const declaredByPackage =
      declarations.length > 0 &&
      declarations.every((d) => {
        const sf = ts.getSourceFileOfNode(d);
        // A JavaScript package's .d.ts types a body the analysis does not
        // read, and its .js source declares values, not records: only a
        // TypeScript package source declares records the compiler lowers
        // with reads the walk can see.
        if (sf.isDeclarationFile || isJsSourceFile(sf)) return false;
        if (!isPackageFile(sf, this.isStdlibFile)) return false;
        // Only a NAMED record is narrowed. An anonymous type literal in
        // package source is a value shape the package builds itself (a
        // toJSON result, an options object) whose members may be read
        // reflectively, and a narrowed shape would drop them.
        return (
          ts.isInterfaceDeclaration(d) ||
          ts.isTypeAliasDeclaration(d) ||
          ts.isClassDeclaration(d) ||
          ts.isClassExpression(d)
        );
      });
    if (declaredByPackage && (type.flags & ts.TypeFlags.Object) !== 0) {
      for (const prop of this.checker.getPropertiesOfType(type)) {
        if (!this.isPackageProperty(prop, type)) continue;
        const name = ts.symbolName(prop);
        if (name.startsWith("__@")) continue;
        if (names === null) names = new Set();
        names.add(name);
      }
    }
    this.state.packageProps.set(id, names);
    return names;
  }
}

/** The program's package member reachability: null when the loaded program
 * has no package file (zero work, zero shape changes). */
export function computePackageMemberReachability(
  program: ts.Program,
  moduleOrder: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  isStdlibFile: (sf: ts.SourceFile) => boolean,
): PackageMemberReachability | null {
  if (!program.getSourceFiles().some((sf) => isPackageFile(sf, isStdlibFile))) return null;
  const checker = program.getTypeChecker();
  const state: DemandState = {
    demands: new Map(),
    whole: new Map(),
    cycles: new Map(),
    types: new Map(),
    packageProps: new Map(),
    pendingFlows: [],
  };
  const analysis = new PackageMemberReachability(checker, isStdlibFile, state);
  const walker = new ReachabilityWalker(checker, isStdlibFile, state, analysis);
  walker.run(moduleOrder, entry);
  // A program with a very large package-record surface keeps every member:
  // re-propagating its demands is not bounded by any useful budget, and the
  // analysis never trades a package field for narrowing.
  // A cheap size gate: the property enumeration that would name the package
  // records exactly is itself too expensive at this scale.
  if (state.types.size > MAX_ANALYSIS_TYPES) return null;
  const fixpoint = new DemandFixpoint(checker, state);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (!fixpoint.run()) return null;
    if (!walker.wakeDeferredMembers(analysis, state)) break;
  }
  return analysis;
}

/* -------------------------------------------------------------------------
 * The AST walk: reachable code only, seeding direct reads and flow edges.
 * ---------------------------------------------------------------------- */

class ReachabilityWalker {
  /** Package function/const/class declarations, by the symbol the program
   * reads them through. */
  private readonly packageDeclarations = new Map<ts.Symbol, ts.Node>();
  /** Package object-literal members by name, woken by demand. */
  private readonly deferredPackageMethods = new Map<string, { type: ts.Type; node: ts.Node }[]>();
  private readonly walkedNodes = new Set<ts.Node>();
  private readonly walkedSymbols = new Set<ts.Symbol>();
  private readonly pendingBodies: ts.Node[] = [];

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly isStdlibFile: (sf: ts.SourceFile) => boolean,
    private readonly state: DemandState,
    private readonly analysis: PackageMemberReachability,
  ) {}

  run(moduleOrder: readonly ts.SourceFile[], entry: ts.SourceFile): void {
    for (const sf of moduleOrder) {
      if (isPackageFile(sf, this.isStdlibFile)) this.indexPackageFile(sf);
      else this.walkList(sf.statements.nodes);
    }
    if (!moduleOrder.includes(entry) && !isPackageFile(entry, this.isStdlibFile))
      this.walkList(entry.statements.nodes);
    this.drainBodies();
  }

  /** Walks the deferred package methods whose member a type now demands;
   * true when any body was walked (another fixpoint round is worth it). */
  wakeDeferredMembers(analysis: PackageMemberReachability, _state: DemandState): boolean {
    let woke = false;
    for (const [name, entries] of this.deferredPackageMethods) {
      for (const entry of entries) {
        if (this.walkedNodes.has(entry.node)) continue;
        const demand = analysis.demandFor(entry.type);
        if (demand === null) continue;
        const wanted =
          demand.kind === "all" || (demand.kind === "subset" && demand.members.has(name));
        if (!wanted) continue;
        this.pendingBodies.push(entry.node);
        woke = true;
      }
    }
    if (woke) this.drainBodies();
    return woke;
  }

  private drainBodies(): void {
    while (this.pendingBodies.length > 0) {
      const node = this.pendingBodies.pop()!;
      this.walk(node, true);
    }
  }

  /** A package file: index top-level declarations; walk only top-level
   * statements (never function bodies or dead pure const initializers). */
  private indexPackageFile(sf: ts.SourceFile): void {
    for (const statement of sf.statements.nodes) {
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations.nodes) {
          if (ts.isIdentifier(decl.name)) {
            const sym = this.checker.getSymbolAtLocation(decl.name);
            if (sym !== undefined) this.packageDeclarations.set(sym, decl);
          }
          if (decl.initializer !== undefined) this.walk(decl.initializer);
        }
        continue;
      }
      if (
        (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
        statement.name !== undefined
      ) {
        const sym = this.checker.getSymbolAtLocation(statement.name);
        if (sym !== undefined) this.packageDeclarations.set(sym, statement);
        continue;
      }
      // A JavaScript package exports through assignments; an exported
      // function's body is walked when reachable code names the export, so
      // the members its code reads are reads.
      if (
        ts.isExpressionStatement(statement) &&
        ts.isBinaryExpression(statement.expression) &&
        statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        this.indexJsExport(statement.expression)
      )
        continue;
      this.walk(statement);
    }
  }

  /** Indexes `exports.x = …`, `module.exports.x = …` and
   * `module.exports = { x: … }`: true when the assignment was one. */
  private indexJsExport(assign: ts.BinaryExpression): boolean {
    const left = assign.left;
    const right = assign.right;
    let nameNode: ts.Node | undefined;
    if (ts.isPropertyAccessExpression(left)) {
      const owner = left.expression;
      const onExports =
        (ts.isIdentifier(owner) && owner.text === "exports") ||
        (ts.isPropertyAccessExpression(owner) &&
          ts.isIdentifier(owner.expression) &&
          owner.expression.text === "module" &&
          owner.name.text === "exports");
      if (onExports) nameNode = left.name;
      else if (
        ts.isIdentifier(owner) &&
        owner.text === "module" &&
        left.name.text === "exports" &&
        ts.isObjectLiteralExpression(right)
      ) {
        for (const prop of right.properties.nodes) {
          const name = (prop as { name?: ts.Node }).name;
          if (name === undefined || !ts.isIdentifier(name)) continue;
          const sym = this.checker.getSymbolAtLocation(name);
          const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop;
          const deferred =
            ts.isFunctionExpression(value) ||
            ts.isArrowFunction(value) ||
            ts.isMethodDeclaration(prop);
          if (deferred) {
            if (sym !== undefined) this.packageDeclarations.set(sym, value);
          } else this.walk(value);
        }
        return true;
      }
    }
    if (nameNode === undefined) return false;
    const sym = this.checker.getSymbolAtLocation(nameNode);
    const deferred =
      ts.isFunctionExpression(right) || ts.isArrowFunction(right) || ts.isClassExpression(right);
    if (deferred) {
      if (sym !== undefined) this.packageDeclarations.set(sym, right);
    } else this.walk(right);
    return true;
  }

  private walkList(nodes: readonly ts.Node[]): void {
    for (const node of nodes) this.walk(node);
  }

  /** Enqueues a package declaration's body when reached code names it. */
  private reachSymbol(node: ts.Node): void {
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return;
    let sym = this.checker.getSymbolAtLocation(node);
    if (sym === undefined) return;
    // An imported name is an ALIAS symbol; the package declaration is the
    // symbol it aliases.
    if ((sym.flags & ts.SymbolFlags.Alias) !== 0) sym = this.checker.getAliasedSymbol(sym);
    const decl = this.packageDeclarations.get(sym);
    if (decl === undefined || this.walkedSymbols.has(sym)) return;
    this.walkedSymbols.add(sym);
    this.pendingBodies.push(decl);
  }

  /** `reachedBody` walks a deferred package object member because reachable
   * code demanded it: the member must not be deferred again (its body is
   * what contributes the field reads). */
  private walk(node: ts.Node, reachedBody = false): void {
    if (this.walkedNodes.has(node)) return;
    if (!reachedBody && this.isDeferredPackageMethod(node)) {
      // An ordinary property initializer runs when the literal is built, even
      // when its member is pruned from the shape: the reads it makes keep
      // their sources' members. Function, arrow and class values only run
      // when called or constructed, so their bodies stay deferred.
      if (ts.isPropertyAssignment(node) && this.initializerRunsWhenBuilt(node.initializer))
        this.walk(node.initializer);
      return;
    }
    this.walkedNodes.add(node);

    if (ts.isPropertyAccessExpression(node)) {
      this.reachSymbol(node.expression);
      this.seedMemberRead(node.expression, node.name.text);
    } else if (ts.isElementAccessExpression(node)) {
      this.reachSymbol(node.expression);
      this.seedElementRead(node);
    } else if (ts.isBinaryExpression(node)) {
      this.seedBinary(node);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      this.seedCall(node);
      this.reachSymbol(node.expression);
    } else if (ts.isReturnStatement(node)) {
      this.seedReturnedValue(node.expression);
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      this.seedReturnedValue(node.body);
    } else if (ts.isVariableDeclaration(node)) {
      this.seedDeclaration(node);
    } else if (ts.isSpreadAssignment(node) || ts.isSpreadElement(node)) {
      this.widen(node.expression, "object-spread", locOf(node));
    } else if (ts.isForInStatement(node)) {
      this.widen(node.expression, "for-in", locOf(node));
    } else if (ts.isAwaitExpression(node)) {
      for (const part of this.constituents(this.typeOf(node.expression)))
        this.demand(part, "then", locOf(node));
    } else if (ts.isTemplateExpression(node)) {
      for (const span of node.templateSpans.nodes) this.demandStringConversion(span.expression);
    } else if (ts.isBindingElement(node)) {
      this.seedBindingElement(node);
    }

    ts.forEachChild(node, (child) => this.walk(child));
  }

  private demandStringConversion(node: ts.Expression): void {
    const site = locOf(node);
    for (const part of this.constituents(this.typeOf(node))) {
      this.demand(part, "toString", site);
      this.demand(part, "valueOf", site);
    }
  }

  /** Whether a property initializer's expression runs when the object
   * literal is built. A function, arrow or class VALUE is created then but
   * its body only runs when called or constructed, so it stays deferred. */
  private initializerRunsWhenBuilt(init: ts.Expression): boolean {
    const value = withoutParenthesesTypeWrappers(init);
    return !(
      ts.isFunctionExpression(value) ||
      ts.isArrowFunction(value) ||
      ts.isClassExpression(value)
    );
  }

  /** A body declared inside a package object literal: deferred until its
   * member is demanded on the literal's type. */
  private isDeferredPackageMethod(node: ts.Node): boolean {
    const parent = node.parent;
    if (parent === undefined || !ts.isObjectLiteralExpression(parent)) return false;
    let nameNode: ts.Node | undefined;
    if (
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isPropertyAssignment(node)
    )
      nameNode = (node as { name?: ts.Node }).name;
    else if (ts.isPropertyDeclaration(node)) nameNode = node.name;
    if (nameNode === undefined || !ts.isIdentifier(nameNode)) return false;
    if (!isPackageFile(ts.getSourceFileOfNode(node), this.isStdlibFile)) return false;
    // The owner a demand names is the type the value is USED at — the
    // annotated or contextual interface — not the literal's fresh type.
    const owner = this.checker.getContextualType(parent) ?? this.checker.getTypeAtLocation(parent);
    // A literal type the analysis does not narrow (an unannotated object
    // literal) can never wake a deferred member: its whole shape is kept,
    // but a member the program reads still runs. Walk the member with the
    // literal instead of deferring it, so the reads inside it demand their
    // own sources' members.
    if (this.analysis.packagePropertyNames(owner) === null) return false;
    const name = nameNode.text;
    let byName = this.deferredPackageMethods.get(name);
    if (byName === undefined) this.deferredPackageMethods.set(name, (byName = []));
    // Discovery can meet a member more than once (a declaration walked on
    // its own and again as its initializer's child); register it once.
    if (!byName.some((entry) => entry.node === node)) byName.push({ type: owner, node });
    return true;
  }

  private seedMemberRead(receiver: ts.Expression, member: string): void {
    const site = locOf(receiver);
    for (const part of this.constituents(this.typeOf(receiver))) this.demand(part, member, site);
  }

  private seedElementRead(node: ts.ElementAccessExpression): void {
    const site = locOf(node);
    const keys = this.literalKeys(node.argumentExpression);
    for (const part of this.constituents(this.typeOf(node.expression))) {
      if (keys === null) this.widenType(part, "dynamic-key-access", site);
      else for (const key of keys) this.demand(part, key, site);
    }
  }

  private seedBinary(node: ts.BinaryExpression): void {
    const site = locOf(node);
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.InKeyword) {
      const keys = this.literalKeys(node.left);
      for (const part of this.constituents(this.typeOf(node.right))) {
        if (keys === null) this.widenType(part, "dynamic-in", site);
        else for (const key of keys) this.demand(part, key, site);
      }
      return;
    }
    if (ts.isPropertyAccessExpression(node.left)) {
      this.seedMemberRead(node.left.expression, node.left.name.text);
      this.addFlow(this.typeOf(node.right), this.typeOf(node.left), site);
    } else if (ts.isElementAccessExpression(node.left)) {
      const keys = this.literalKeys(node.left.argumentExpression);
      for (const part of this.constituents(this.typeOf(node.left.expression))) {
        if (keys === null) this.widenType(part, "dynamic-key-access", site);
        else for (const key of keys) this.demand(part, key, site);
      }
      this.addFlow(this.typeOf(node.right), this.typeOf(node.left), site);
    } else if (op === ts.SyntaxKind.EqualsToken) {
      this.addFlow(this.typeOf(node.right), this.typeOf(node.left), site);
    }
  }

  private seedCall(node: ts.CallExpression | ts.NewExpression): void {
    const site = locOf(node);
    this.seedWholeObjectCall(node);
    const signature = this.checker.getResolvedSignature(node);
    if (signature === undefined) return;
    const params = signature.getParameters();
    const args = node.arguments?.nodes ?? [];
    // A call into package code: the callee's body (often JavaScript the
    // walker does not index) may read any member of its arguments, so the
    // values passed to it keep their whole shape. The RESOLVED signature's
    // declaration names the callee's source, which covers generic and
    // instantiated calls whose callee expression alone does not resolve to
    // the package declaration.
    const calleeDecl = signature.declaration;
    if (
      this.calleeIsPackageCode(node.expression) ||
      (calleeDecl !== undefined &&
        isPackageFile(ts.getSourceFileOfNode(calleeDecl), this.isStdlibFile))
    ) {
      for (const arg of args) this.widenRecursive(arg, "package-call", site);
      // The call site's parameter types are the destinations those arguments
      // convert into (a generic instantiation's parameters included): they
      // keep their whole shape too, so the conversion never drops a field
      // the package body can read.
      for (const param of params)
        this.widenTypeRecursive(this.checker.getTypeOfSymbol(param), "package-call", site);
    }
    for (let i = 0; i < args.length; i++) {
      const param = params[i];
      if (param === undefined) break;
      const paramType = this.checker.getTypeOfSymbol(param);
      this.addFlow(this.typeOf(args[i]!), paramType, site);
      this.addCallbackFlow(this.typeOf(args[i]!), paramType, site);
    }
    // Per-call-site generic substitution: a demand on the declaration's type
    // parameter (the declared parameter type) reaches this call's instantiated
    // type through a flow edge; no other call site sees it.
    const decl = signature.declaration;
    if (decl !== undefined && ts.isFunctionLike(decl)) {
      const declParams = decl.parameters.nodes ?? [];
      for (let i = 0; i < Math.min(declParams.length, params.length); i++) {
        const typeNode = declParams[i]!.type;
        if (typeNode !== undefined)
          this.addFlow(
            this.checker.getTypeOfSymbol(params[i]!),
            this.checker.getTypeAtLocation(typeNode),
            site,
          );
      }
      const declRet = (decl as { type?: ts.TypeNode }).type;
      if (declRet !== undefined && ts.isCallExpression(node))
        this.addFlow(this.typeOf(node), this.checker.getTypeAtLocation(declRet), site);
    }
    const ret = this.checker.getReturnTypeOfSignature(signature);
    this.addFlow(ret, this.typeOf(node), site);
  }

  /** A returned value converts into the enclosing function's declared return
   * type: an opaque one (unknown, any, object) reads the whole value, so a
   * package record returned through it keeps every member a later
   * destination observes. */
  private seedReturnedValue(value: ts.Expression | undefined): void {
    if (value === undefined) return;
    let fn: ts.Node | undefined = value.parent;
    while (fn !== undefined && !ts.isFunctionLike(fn)) fn = fn.parent;
    if (fn === undefined) return;
    const typeNode = (fn as { type?: ts.TypeNode }).type;
    let declared: ts.Type | undefined;
    if (typeNode !== undefined) {
      if (ts.isTypePredicateNode(typeNode)) return;
      declared = this.checker.getTypeAtLocation(typeNode);
    } else if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
      // A CONTEXTUALLY typed function (a callback typed by its caller) has
      // no return annotation: the caller's parameter type is the contract,
      // and an opaque one reads the whole returned value.
      const contextual = this.checker.getContextualType(fn);
      const signature =
        contextual === undefined
          ? undefined
          : this.checker.getSignaturesOfType(contextual, ts.SignatureKind.Call)[0];
      declared =
        signature === undefined ? undefined : this.checker.getReturnTypeOfSignature(signature);
    }
    if (declared === undefined) return;
    this.addFlow(this.typeOf(value), declared, locOf(value));
  }

  /** Whether the callee of a call is declared in package code. */
  private calleeIsPackageCode(callee: ts.Expression): boolean {
    let sym = this.checker.getSymbolAtLocation(callee);
    if (sym === undefined) return false;
    if ((sym.flags & ts.SymbolFlags.Alias) !== 0) sym = this.checker.getAliasedSymbol(sym);
    const decl = sym.declarations[0];
    return decl !== undefined && isPackageFile(ts.getSourceFileOfNode(decl), this.isStdlibFile);
  }

  /** Whole-object observations by well-known library call. */
  private seedWholeObjectCall(node: ts.CallExpression | ts.NewExpression): void {
    const callee = node.expression;
    if (callee === undefined) return;
    const site = locOf(node);
    let name: string | null = null;
    let receiver: string | null = null;
    if (ts.isPropertyAccessExpression(callee)) {
      name = callee.name.text;
      if (ts.isIdentifier(callee.expression)) receiver = callee.expression.text;
    } else if (ts.isIdentifier(callee)) {
      receiver = callee.text;
    }
    if (name === null) return;
    const args = node.arguments?.nodes ?? [];
    const first = args[0];
    if (receiver === "JSON" && name === "stringify") {
      if (first !== undefined) this.widenRecursive(first, "json-stringify", site);
      return;
    }
    if (receiver === "Object") {
      if (name === "hasOwn" || name === "getOwnPropertyDescriptor") {
        const keys = args[1] !== undefined ? this.literalKeys(args[1]!) : null;
        if (first !== undefined && keys !== null) {
          for (const part of this.constituents(this.typeOf(first)))
            for (const key of keys) this.demand(part, key, site);
        } else if (first !== undefined) this.widen(first, "object-reflection", site);
        return;
      }
      if (
        name === "keys" ||
        name === "values" ||
        name === "entries" ||
        name === "getOwnPropertyNames" ||
        name === "getOwnPropertyDescriptors" ||
        name === "assign"
      ) {
        const target = name === "assign" ? args[1] : first;
        if (target !== undefined) this.widen(target, "object-reflection", site);
        return;
      }
    }
    if (receiver === "Reflect" && (name === "get" || name === "has")) {
      const keys = args[1] !== undefined ? this.literalKeys(args[1]!) : null;
      if (first !== undefined && keys !== null) {
        for (const part of this.constituents(this.typeOf(first)))
          for (const key of keys) this.demand(part, key, site);
      } else if (first !== undefined) this.widen(first, "object-reflection", site);
      return;
    }
    if (receiver === "Reflect" && name === "ownKeys") {
      if (first !== undefined) this.widen(first, "object-reflection", site);
      return;
    }
    if (name === "inspect" || name === "structuredClone") {
      if (first !== undefined)
        this.widenRecursive(first, name === "inspect" ? "inspect" : "structured-clone", site);
      return;
    }
    if (
      receiver === "console" &&
      (name === "log" ||
        name === "dir" ||
        name === "error" ||
        name === "warn" ||
        name === "info" ||
        name === "debug")
    ) {
      for (const arg of args) this.widenRecursive(arg, "inspect", site);
    }
  }

  private seedDeclaration(node: ts.VariableDeclaration): void {
    if (node.initializer === undefined) return;
    const site = locOf(node.initializer);
    const initializerType = this.typeOf(node.initializer);
    const target =
      node.type !== undefined ? this.checker.getTypeAtLocation(node.type) : initializerType;
    this.addFlow(initializerType, target, site);
    if (!ts.isIdentifier(node.name)) {
      for (const part of this.constituents(initializerType))
        this.demandPattern(part, node.name, site);
    }
  }

  private demandPattern(type: ts.Type, pattern: ts.BindingName, site: SrcLoc): void {
    if (!ts.isObjectBindingPattern(pattern)) return;
    for (const element of pattern.elements.nodes) {
      if (element.dotDotDotToken !== undefined) {
        this.widenType(type, "object-rest", site);
        continue;
      }
      const name = this.bindingName(element);
      if (name === null) this.widenType(type, "computed-destructure", site);
      else this.demand(type, name, site);
    }
  }

  private seedBindingElement(node: ts.BindingElement): void {
    const parent = node.parent;
    if (parent === undefined || !ts.isObjectBindingPattern(parent)) return;
    const source = this.bindingSourceType(parent);
    if (source === null) return;
    const site = locOf(node);
    for (const part of this.constituents(source)) {
      if (node.dotDotDotToken !== undefined) {
        this.widenType(part, "object-rest", site);
        continue;
      }
      const name = this.bindingName(node);
      if (name === null) this.widenType(part, "computed-destructure", site);
      else this.demand(part, name, site);
      if (node.initializer !== undefined)
        this.addFlow(this.typeOf(node.initializer), this.typeOf(node), site);
    }
  }

  private bindingSourceType(pattern: ts.ObjectBindingPattern): ts.Type | null {
    const parent = pattern.parent;
    if (
      parent !== undefined &&
      ts.isVariableDeclaration(parent) &&
      parent.initializer !== undefined
    )
      return this.typeOf(parent.initializer);
    return this.checker.getTypeAtLocation(pattern);
  }

  private bindingName(node: ts.BindingElement): string | null {
    const named = node.propertyName ?? node.name;
    return ts.isIdentifier(named) ? named.text : null;
  }

  private addCallbackFlow(from: ts.Type, to: ts.Type, _site: SrcLoc): void {
    const fromSigs = this.checker.getCallSignatures(from);
    const toSigs = this.checker.getCallSignatures(to);
    for (let i = 0; i < Math.min(fromSigs.length, toSigs.length); i++) {
      this.state.pendingFlows.push({
        from: this.checker.getReturnTypeOfSignature(toSigs[i]!),
        to: this.checker.getReturnTypeOfSignature(fromSigs[i]!),
        depth: 0,
      });
      const fromParams = fromSigs[i]!.getParameters();
      const toParams = toSigs[i]!.getParameters();
      for (let p = 0; p < Math.min(fromParams.length, toParams.length); p++)
        this.state.pendingFlows.push({
          from: this.checker.getTypeOfSymbol(toParams[p]!),
          to: this.checker.getTypeOfSymbol(fromParams[p]!),
          depth: 0,
        });
    }
  }

  private addFlow(from: ts.Type, to: ts.Type, site: SrcLoc): void {
    // A conversion into a record the analysis does not narrow copies that
    // record's members: each is a read of the source.
    if (
      (from as { id?: number }).id !== (to as { id?: number }).id &&
      this.isLocalRecordShape(to) &&
      this.isRecordShape(from)
    )
      for (const name of this.memberNamesOf(to)) this.demand(from, name, site);
    // A destination that takes its value as an opaque object (unknown, any,
    // object, {}) can read any member, implicit hooks such as toJSON
    // included: the whole source record is demanded.
    if (this.isOpaqueDestination(to)) {
      this.widenTypeRecursive(from, "escape-to-dynamic", site);
      return;
    }
    this.state.pendingFlows.push({ from, to, depth: 0 });
  }

  /** A record the analysis does not narrow (a local interface or any other
   * record outside package records). */
  private isLocalRecordShape(type: ts.Type): boolean {
    return this.isRecordShape(type) && this.analysis.packagePropertyNames(type) === null;
  }

  /** A record shape a conversion copies field by field. */
  private isRecordShape(type: ts.Type): boolean {
    if ((type.flags & ts.TypeFlags.Object) === 0) return false;
    return (
      this.memberNamesOf(type).length > 0 &&
      this.checker.getCallSignatures(type).length === 0 &&
      this.checker.getConstructSignatures(type).length === 0
    );
  }

  private readonly memberNamesByType = new Map<number, string[]>();
  private memberNamesOf(type: ts.Type): string[] {
    const id = (type as { id?: number }).id;
    if (id !== undefined) {
      const known = this.memberNamesByType.get(id);
      if (known !== undefined) return known;
    }
    const names: string[] = [];
    for (const prop of this.checker.getPropertiesOfType(type)) {
      const name = ts.symbolName(prop);
      if (!name.startsWith("__@")) names.push(name);
    }
    if (id !== undefined) this.memberNamesByType.set(id, names);
    return names;
  }

  /** Whether a slot takes its value as an opaque object: unknown, any,
   * object, or an object type with no members and no signatures. */
  private isOpaqueDestination(type: ts.Type): boolean {
    const flags = type.flags;
    if ((flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) !== 0) return true;
    if ((flags & ts.TypeFlags.NonPrimitive) !== 0) return true;
    if ((flags & ts.TypeFlags.Object) === 0) return false;
    return (
      this.checker.getPropertiesOfType(type).length === 0 &&
      this.checker.getCallSignatures(type).length === 0 &&
      this.checker.getConstructSignatures(type).length === 0
    );
  }

  private constituents(type: ts.Type): ts.Type[] {
    if (type.isUnionType() || type.isIntersectionType()) {
      return ts
        .constituentTypes(type)
        .filter(
          (arm) =>
            (arm.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) === 0,
        );
    }
    return [type];
  }

  private typeOf(node: ts.Node): ts.Type {
    const type = this.checker.getTypeAtLocation(node);
    const id = (type as { id?: number }).id;
    if (id !== undefined) this.state.types.set(id, type);
    return type;
  }

  private demand(type: ts.Type, member: string, site: SrcLoc | null): void {
    const id = (type as { id?: number }).id;
    if (id === undefined) return;
    this.state.types.set(id, type);
    let set = this.state.demands.get(id);
    if (set === undefined) this.state.demands.set(id, (set = new Set()));
    set.add(member);
    void site;
  }

  private widen(node: ts.Expression, reason: WholeObjectReason, site: SrcLoc): void {
    for (const part of this.constituents(this.typeOf(node))) this.widenType(part, reason, site);
  }

  private widenType(type: ts.Type, reason: WholeObjectReason, site: SrcLoc | null): void {
    const id = (type as { id?: number }).id;
    if (id === undefined) return;
    this.state.types.set(id, type);
    if (!this.state.whole.has(id)) this.state.whole.set(id, { reason, site });
  }

  /** A whole-object observation of a value and every data value under it. */
  private widenRecursive(node: ts.Expression, reason: WholeObjectReason, site: SrcLoc): void {
    this.widenTypeRecursive(this.typeOf(node), reason, site);
  }

  /** A whole-object observation of a type and every data value under it:
   * object members, and the element types of arrays, tuples and index
   * signatures, so stringifying an array of records reaches each element's
   * own members. */
  private widenTypeRecursive(type: ts.Type, reason: WholeObjectReason, site: SrcLoc): void {
    const seen = new Set<number>();
    const visit = (current: ts.Type, depth: number): void => {
      const id = (current as { id?: number }).id;
      if (id === undefined || seen.has(id) || depth > MAX_FLOW_INDUCTION_DEPTH) return;
      seen.add(id);
      this.widenType(current, reason, site);
      // Arrays, tuples and other references: their element types are data
      // the value holds. An element type that is a union (`(Row | null)[]`)
      // contributes each arm: the record arm's members are the value's own.
      if (current.isTypeReference())
        for (const arg of this.checker.getTypeArguments(current))
          for (const part of this.constituents(arg)) visit(part, depth + 1);
      for (const info of this.checker.getIndexInfosOfType(current))
        for (const part of this.constituents(info.type)) visit(part, depth + 1);
      for (const prop of this.checker.getPropertiesOfType(current)) {
        const propType = this.checker.getTypeOfSymbol(prop);
        if (this.checker.getCallSignatures(propType).length > 0) continue;
        for (const part of this.constituents(propType)) visit(part, depth + 1);
      }
    };
    for (const part of this.constituents(type)) visit(part, 0);
  }

  /** Literal keys of a key expression, or null when the key is not a
   * bounded set of literals. */
  private literalKeys(node: ts.Expression): string[] | null {
    const out: string[] = [];
    const collect = (expr: ts.Expression): boolean => {
      if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        out.push(expr.text);
        return true;
      }
      if (ts.isNumericLiteral(expr)) {
        out.push(expr.text);
        return true;
      }
      if (
        ts.isParenthesizedExpression(expr) ||
        ts.isAsExpression(expr) ||
        ts.isSatisfiesExpression(expr) ||
        ts.isNonNullExpression(expr)
      )
        return collect(expr.expression);
      if (ts.isAssertionExpression(expr))
        return collect((expr as unknown as { expression: ts.Expression }).expression);
      return false;
    };
    if (collect(node)) return out;
    const keyType = this.typeOf(node);
    const values = keyType.isUnionType() ? ts.constituentTypes(keyType) : [keyType];
    const keys: string[] = [];
    for (const value of values) {
      if ((value.flags & ts.TypeFlags.StringLiteral) !== 0)
        keys.push((value as { value: string }).value);
      else if ((value.flags & ts.TypeFlags.NumberLiteral) !== 0)
        keys.push(String((value as { value: number }).value));
      else return null;
      if (keys.length > MAX_LITERAL_KEYS) return null;
    }
    return keys.length > 0 ? keys : null;
  }
}

/* -------------------------------------------------------------------------
 * The fixpoint: flow edges carry demands backward; containers and signatures
 * carry them through; a non-regular self-embedding stops as a cycle.
 * ---------------------------------------------------------------------- */

class DemandFixpoint {
  /** Every edge ever added, by the target type id. */
  private readonly incoming = new Map<number, FlowEdge[]>();
  /** Per edge, the target members already carried into the source: an edge
   * is re-walked when the target's demand set or whole-object status grows,
   * so a member demanded later still flows back through it. */
  private readonly carried = new Map<string, Set<string>>();
  /** Edges whose function and container flows were induced (once each). */
  private readonly composites = new Set<string>();
  /** Induced edges (depth > 0) are walked once: their targets' demands were
   * settled when they were induced, and re-walking them multiplies the work
   * without covering a source-level path. Walk edges (depth 0) are the ones a
   * later demand flows back through. */
  private readonly walkedInduced = new Set<string>();
  /** Targets whose demands grew since their edges were last walked. */
  private readonly dirty: number[] = [];
  private readonly dirtySet = new Set<number>();
  private readonly sources = new Map<number, ts.Type[]>();
  /** Whole-object targets already queued for their sources. */
  private readonly wholeScheduled = new Set<number>();
  /** (edge, member) pairs carried this run, against the work budget. */
  private work = 0;
  /** getPropertyOfType answers by type id and member: every edge asks the
   * checker the same questions. */
  private readonly propCache = new Map<number, Map<string, ts.Symbol | undefined>>();

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly state: DemandState,
  ) {}

  /** True when the demands settled. A false answer means the analysis could
   * not settle them inside its work budget and the caller keeps every
   * member: an over-budget program loses the narrowing, never a field a
   * package can read. */
  run(): boolean {
    for (const id of this.state.demands.keys()) this.markDirty(id);
    this.work = 0;
    for (;;) {
      if (this.state.pendingFlows.length > 0) {
        for (const edge of this.state.pendingFlows) this.addEdge(edge);
        this.state.pendingFlows = [];
      }
      // A whole-object target demands all its names from every source, once.
      for (const id of this.state.whole.keys())
        if (!this.wholeScheduled.has(id)) {
          this.wholeScheduled.add(id);
          this.markDirty(id);
        }
      if (this.dirty.length === 0) return true;
      if (this.work > flowWorkBudget()) return false;
      const id = this.dirty.pop()!;
      this.dirtySet.delete(id);
      const edges = this.incoming.get(id) ?? [];
      // Walking an edge costs whatever it enumerates, so the budget counts
      // edge walks as well as carried members.
      this.work += edges.length;
      for (const edge of edges) this.propagate(edge);
    }
  }

  private markDirty(id: number): void {
    if (this.dirtySet.has(id)) return;
    this.dirtySet.add(id);
    this.dirty.push(id);
  }

  private addEdge(edge: FlowEdge): void {
    const toId = (edge.to as { id?: number }).id;
    if (toId === undefined) return;
    if (edge.depth > MAX_FLOW_INDUCTION_DEPTH) {
      this.recordCycle(edge.to);
      return;
    }
    let edges = this.incoming.get(toId);
    if (edges === undefined) this.incoming.set(toId, (edges = []));
    edges.push(edge);
    let sources = this.sources.get(toId);
    if (sources === undefined) this.sources.set(toId, (sources = []));
    if (!sources.includes(edge.from)) sources.push(edge.from);
    this.markDirty(toId);
  }

  private propagate(edge: FlowEdge): void {
    const fromId = (edge.from as { id?: number }).id;
    const toId = (edge.to as { id?: number }).id;
    if (fromId === undefined || toId === undefined) return;
    const key = `${fromId}>${toId}`;
    let seen = this.carried.get(key);
    if (seen === undefined) {
      seen = new Set();
      this.carried.set(key, seen);
    }
    const toWhole = this.state.whole.get(toId);
    const site = toWhole === undefined ? null : toWhole.site;
    // A conversion between two record shapes COPIES the destination's
    // members, so each of them is a read of the source: a package record
    // assigned to a local interface must keep the members that interface
    // declares even when the program never reads them. A whole-object
    // demand reads every member the target declares; a subset demand reads
    // the members recorded for it. The two sets are walked as themselves —
    // their element type differs, and a union of them has no single
    // iteration layout.
    if (toWhole !== undefined) {
      for (const member of this.memberNames(edge.to)) this.demandMember(edge, member, seen, site);
    } else {
      const stored = this.state.demands.get(toId);
      if (stored !== undefined)
        for (const member of stored) this.demandMember(edge, member, seen, site);
    }
    if (edge.depth > 0) {
      if (this.walkedInduced.has(key)) return;
      this.walkedInduced.add(key);
    }
    if (this.composites.has(key)) return;
    this.composites.add(key);
    // Functions: returns covariant, parameters contravariant.
    const fromSigs = this.checker.getCallSignatures(edge.from);
    const toSigs = this.checker.getCallSignatures(edge.to);
    for (let i = 0; i < Math.min(fromSigs.length, toSigs.length); i++) {
      this.addEdge({
        from: this.checker.getReturnTypeOfSignature(toSigs[i]!),
        to: this.checker.getReturnTypeOfSignature(fromSigs[i]!),
        depth: edge.depth + 1,
      });
      const fromParams = fromSigs[i]!.getParameters();
      const toParams = toSigs[i]!.getParameters();
      for (let p = 0; p < Math.min(fromParams.length, toParams.length); p++)
        this.addEdge({
          from: this.checker.getTypeOfSymbol(toParams[p]!),
          to: this.checker.getTypeOfSymbol(fromParams[p]!),
          depth: edge.depth + 1,
        });
    }
    // Containers: type arguments flow positionally.
    const fromArgs = this.typeArguments(edge.from);
    const toArgs = this.typeArguments(edge.to);
    for (let i = 0; i < Math.min(fromArgs.length, toArgs.length); i++)
      this.addEdge({ from: fromArgs[i]!, to: toArgs[i]!, depth: edge.depth + 1 });
  }

  /** One member of a propagation edge: the source is read for it, and the
   * pair's property types get their own edge. */
  private demandMember(
    edge: FlowEdge,
    member: string,
    seen: Set<string>,
    site: SrcLoc | null,
  ): void {
    if (seen.has(member)) return;
    seen.add(member);
    this.work++;
    this.demand(edge.from, member, site);
    const fromProp = this.prop(edge.from, member);
    const toProp = this.prop(edge.to, member);
    if (fromProp !== undefined && toProp !== undefined)
      this.addEdge({
        from: this.checker.getTypeOfSymbol(fromProp),
        to: this.checker.getTypeOfSymbol(toProp),
        depth: edge.depth + 1,
      });
  }

  private prop(type: ts.Type, member: string): ts.Symbol | undefined {
    const id = (type as { id?: number }).id;
    const answer = this.checker.getPropertyOfType(type, member);
    if (id === undefined) return answer;
    let byMember = this.propCache.get(id);
    if (byMember === undefined) this.propCache.set(id, (byMember = new Map()));
    byMember.set(member, answer);
    return answer;
  }

  private typeArguments(type: ts.Type): readonly ts.Type[] {
    if (!type.isTypeReference()) return [];
    return this.checker.getTypeArguments(type);
  }

  private memberNames(type: ts.Type): string[] {
    const names: string[] = [];
    for (const prop of this.checker.getPropertiesOfType(type)) {
      const name = ts.symbolName(prop);
      if (!name.startsWith("__@")) names.push(name);
    }
    return names;
  }

  private demand(type: ts.Type, member: string, site: SrcLoc | null): boolean {
    const id = (type as { id?: number }).id;
    if (id === undefined) return false;
    this.state.types.set(id, type);
    let set = this.state.demands.get(id);
    if (set === undefined) this.state.demands.set(id, (set = new Set()));
    if (set.has(member)) return false;
    set.add(member);
    this.markDirty(id);
    void site;
    return true;
  }

  /** A demand that grew past the induction depth is a non-regular
   * self-embedding: no finite shape covers it. */
  private recordCycle(type: ts.Type): void {
    const id = (type as { id?: number }).id;
    if (id === undefined || this.state.cycles.has(id)) return;
    const stored = this.state.demands.get(id);
    const members: string[] = stored === undefined ? [] : [...stored].sort();
    const symbol = type.getSymbol();
    this.state.cycles.set(id, {
      member: members[0] ?? "?",
      repeatedTarget: symbol === undefined ? "?" : ts.symbolName(symbol),
      site: null,
    });
  }
}
