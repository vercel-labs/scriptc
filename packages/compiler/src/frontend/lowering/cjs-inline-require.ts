/* Inline CommonJS `require("./x")` of a program module in expression
 * position. A top-level `const m = require("./x")` binding is alias
 * plumbing: member reads resolve to the exporter's declarations, and the
 * statement lowers to the dependency's run-once %init call. An inline
 * require is the same thing without the binding: the %init call runs at
 * exactly the call's position (Node evaluates the module there, or
 * answers from its cache), and the value is then read statically:
 *
 *   - `require("./x").f` and `require("./x").f(...)` over a module whose
 *     exports are a table (member exports or `module.exports = {...}`)
 *     read the member like a binding would;
 *   - `require("./x")` as a value over a module whose whole export is one
 *     value (`module.exports = fn` / `= class {}` / `= make()` / `= 42` /
 *     `= require("./y")`) answers that value.
 *
 * A table module's exports object as a value is the runtime's per-module
 * view over the module's export globals: one object per module (so
 * Node's cache identity holds), live reads, and a read-only surface where
 * Node's exports object accepts writes. */
import { resolve } from "node:path";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { tsgoPath } from "../dts-paths.js";
import { moduleNamespaceDynValue } from "./module-namespace-elements.js";
import { cjsExportsObjectRef } from "./cjs-exports-object-value.js";
import {
  canonicalBuiltinModule,
  cjsExportAssignmentOf,
  cjsExportDiscardReason,
  cjsExportTargetLiteral,
  isCjsJsFile,
  isJsSourceFile,
  isModuleExportsAccess,
  locOf,
  requireBindingEarlyUse7,
  requireSpecOf,
  splitRequireCallOf,
} from "../program.js";
import { createRequireCalleeFileOf } from "./builtins/module-bindings.js";
import { cjsGetterTableOf } from "../cjs-getter-table.js";
import { isCjsRequireGlobal } from "./lower-node-module.js";
import {
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrGlobal,
  type IrStmt,
  type IrType,
  type SrcLoc,
  UNDEFINED_T,
  isUnitType,
} from "../../ir/ir.js";
import { npmStaticAccessorExport } from "../npm-static.js";
import { keyedHelperName } from "./stable-names.js";
import { dynUndefinedExpr, nodeThrowExpr, varRef } from "../../ir/build.js";
import { probeNodeRequireRefusal } from "../npm.js";
import { cjsAccessorCall } from "./lower-exprs.js";
import { isWriteTarget } from "./binding-analysis.js";
import { isCjsExportsIdentifier, isCjsModuleExports } from "./cjs-exports-object.js";
import { resolveCjsRuntime } from "../cjs-resolve.js";
import { isRelativeSpecifier } from "../workspace-registry.js";
import { lowerIslandRequireCall } from "./lower-node-island.js";

export interface InlineRequire {
  call: ts.CallExpression;
  spec: string;
  dep: ts.SourceFile;
}

/** A top-level `var m; m = require("./x")` binding. Node evaluates the
 * require at the assignment; the binding is alias plumbing exactly like
 * `const m = require("./x")` for every later read. */
export interface SplitRequireBinding {
  decl: ts.VariableDeclaration;
  assign: ts.BinaryExpression;
  call: ts.CallExpression;
  spec: string;
  dep: ts.SourceFile;
}

function symbolOfIdentifierValue(lowerer: Lowerer, ident: ts.Identifier): ts.Symbol | undefined {
  const parent = ident.parent;
  // A destructuring shorthand target resolves to the property symbol at
  // the name, but reads/writes the variable through its value symbol.
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === ident) {
    return (
      lowerer.checker.getShorthandAssignmentValueSymbol(parent) ??
      lowerer.checker.getSymbolAtLocation(ident)
    );
  }
  return lowerer.checker.getSymbolAtLocation(ident);
}

function destructuringContainerOf(node: ts.Node): ts.Node | null {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return parent;
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) return parent;
  if (ts.isSpreadElement(parent) && parent.expression === node) return parent;
  if (ts.isSpreadAssignment(parent) && parent.expression === node) return parent;
  return null;
}

function writeTargetOf(node: ts.Node): ts.Node | null {
  let target = node;
  for (;;) {
    const parent = target.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent)
    ) {
      target = parent;
      continue;
    }
    const container = destructuringContainerOf(target);
    if (container === null) break;
    target = container;
  }
  const parent = target.parent;
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === target &&
    ts.isAssignmentOperator(parent.operatorToken.kind)
  )
    return parent;
  if (
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    parent.operand === target &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return parent;
  if ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === target)
    return parent;
  return null;
}

/** The split form of a top-level require binding: `var m; m = require("./x")`.
 * Exactly one write, at a top-level `m = require("<literal>")` statement.
 * Null for the ordinary `const m = require("./x")` declaration and for
 * every form that needs runtime module selection. */
export function splitRequireBindingOf(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): SplitRequireBinding | null {
  // Cheap shape gate before the cache: ordinary declarations never enter the
  // per-Lowerer map.
  if (decl.initializer !== undefined || !ts.isIdentifier(decl.name)) return null;
  const list = decl.parent as ts.VariableDeclarationList;
  if ((list.flags & ts.NodeFlags.Const) !== 0) return null;
  const stmt = list.parent;
  if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return null;
  const cached = lowerer.cjsSplitRequireBindings.get(decl);
  if (cached !== undefined) return cached;
  const result = computeSplitRequireBinding(lowerer, decl);
  lowerer.cjsSplitRequireBindings.set(decl, result);
  return result;
}

function computeSplitRequireBinding(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): SplitRequireBinding | null {
  const sf = ts.getSourceFileOfNode(decl);
  if (!isCjsJsFile(sf, lowerer.program)) return null;
  if (!ts.sourceTextIncludes(sf, "require")) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (symbol === undefined) return null;
  // Merged declarations make the binding's initialization order ambiguous;
  // keep ordinary storage instead of guessing.
  let declarations = 0;
  for (const other of symbol.declarations) {
    if (!ts.isVariableDeclaration(other) || ++declarations > 1) return null;
  }
  if (declarations !== 1) return null;

  // Find the one top-level `m = ...` statement first: most uninitialized
  // variables never reach that shape, so they avoid the full-file write scan.
  let assign: ts.BinaryExpression | null = null;
  for (const stmt of sf.statements.nodes) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const expr = stmt.expression;
    if (
      !ts.isBinaryExpression(expr) ||
      expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isIdentifier(expr.left) ||
      expr.left.text !== decl.name.text ||
      lowerer.checker.getSymbolAtLocation(expr.left) !== symbol
    )
      continue;
    if (assign !== null) return null;
    assign = expr;
  }
  if (assign === null) return null;

  const req = inlineProgramRequireOf(lowerer, assign.right);
  if (req === null) return null;
  // Preflight treats the same bindings as require declarations (module edge,
  // cycle admission, early-read fence); a binding it does not know keeps
  // ordinary storage.
  if (splitRequireCallOf(lowerer.program, decl) !== req.call) return null;

  // Any other write makes the value depend on runtime control flow.
  let writes = 0;
  ts.walkPreorder(sf, (node) => {
    if (!ts.isIdentifier(node) || node.text !== decl.name.text) return;
    if (symbolOfIdentifierValue(lowerer, node) !== symbol) return;
    if (writeTargetOf(node) === null) return;
    if (++writes > 1) return "stop";
  });
  if (writes !== 1) return null;

  return { decl, assign, call: req.call, spec: req.spec, dep: req.dep };
}

/** The split binding an identifier names, or null. */
export function splitRequireBindingOfIdent(
  lowerer: Lowerer,
  ident: ts.Identifier,
): SplitRequireBinding | null {
  const symbol = symbolOfIdentifierValue(lowerer, ident);
  return symbol === undefined ? null : splitBindingOfSymbol(lowerer, symbol);
}

/** The exact top-level assignment statement that initializes `expr`, or null. */
export function splitRequireAssignmentOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): SplitRequireBinding | null {
  if (
    !ts.isBinaryExpression(expr) ||
    expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(expr.left)
  )
    return null;
  const bindingOfIdent = splitRequireBindingOfIdent(lowerer, expr.left);
  return bindingOfIdent !== null && bindingOfIdent.assign === expr ? bindingOfIdent : null;
}

/** The whole-export symbol a module's `module.exports = <value>` names,
 * or null when the module is a table. */
export function wholeExportSymbolOfModule(lowerer: Lowerer, dep: ts.SourceFile): ts.Symbol | null {
  const cached = lowerer.cjsWholeExportSymbols.get(dep);
  if (cached !== undefined) return cached;
  if (cjsNamespaceModule(lowerer, dep)) {
    lowerer.cjsWholeExportSymbols.set(dep, null);
    return null;
  }
  const moduleSymbol = lowerer.checker.getSymbolAtLocation(dep);
  let symbol = moduleSymbol?.getExports()?.get("export=" as ts.__String);
  if (symbol === undefined) {
    lowerer.cjsWholeExportSymbols.set(dep, null);
    return null;
  }
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = lowerer.checker.getAliasedSymbol(symbol);
  lowerer.cjsWholeExportSymbols.set(dep, symbol);
  return symbol;
}

function splitBindingOfSymbol(lowerer: Lowerer, symbol: ts.Symbol): SplitRequireBinding | null {
  const decl = symbol.declarations.find(ts.isVariableDeclaration);
  return decl === undefined ? null : splitRequireBindingOf(lowerer, decl);
}

/** The target whole-export symbol behind a split-binding symbol. When the
 * target's value lives in a snapshot global (an exported binding the module
 * reassigns before the export), the binding reads that storage: the alias
 * chase would land on the live binding and answer a later value than Node's
 * requirer sees. */
function splitWholeExportSymbolOfSymbol(lowerer: Lowerer, symbol: ts.Symbol): ts.Symbol | null {
  const binding = splitBindingOfSymbol(lowerer, symbol);
  if (binding === null) return null;
  return (
    lowerer.wholeExportStorageSymbolOf(binding.dep) ??
    wholeExportSymbolOfModule(lowerer, binding.dep)
  );
}

/** True when a CommonJS module has a live member export (`exports.x` or
 * `module.exports.x`) after all `module.exports =` replacements. Those
 * members need a mutable whole-export root. */
export function cjsHasLiveMemberExports(lowerer: Lowerer, sf: ts.SourceFile): boolean {
  const cached = lowerer.cjsLiveMemberExports.get(sf);
  if (cached !== undefined) return cached;
  const stmts = sf.statements.nodes;
  let lastTable = -1;
  for (let i = 0; i < stmts.length; i++) {
    if (cjsExportAssignmentOf(stmts[i]!)?.kind === "table") lastTable = i;
  }
  let live = false;
  // Only members attached after the last replacement survive in Node.
  if (lastTable >= 0) {
    for (let i = lastTable + 1; i < stmts.length; i++) {
      const stmt = stmts[i]!;
      if (cjsExportAssignmentOf(stmt)?.kind === "member" && cjsExportDiscardReason(stmt) === null) {
        live = true;
        break;
      }
    }
  }
  lowerer.cjsLiveMemberExports.set(sf, live);
  return live;
}

/** The wrapper's export= symbol when a split binding is re-exported whole
 * (`module.exports = m`) and that assignment owns storage for later member
 * writes. Importers must read the wrapper's storage, not the split
 * binding's underlying value. */
function splitWholeExportStorageSymbolOf(lowerer: Lowerer, symbol: ts.Symbol): ts.Symbol | null {
  const binding = splitBindingOfSymbol(lowerer, symbol);
  if (binding === null) return null;
  if (wholeExportSymbolOfModule(lowerer, binding.dep) === null) return null;
  const sf = ts.getSourceFileOfNode(binding.decl);
  if (!cjsHasLiveMemberExports(lowerer, sf)) return null;
  const whole = cjsWholeExportValueOf(sf);
  if (whole === null) return null;
  let rhs: ts.Expression = whole.rhs;
  while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
  if (!ts.isIdentifier(rhs) || lowerer.checker.getSymbolAtLocation(rhs) !== symbol) return null;
  const moduleSymbol = lowerer.checker.getSymbolAtLocation(sf);
  let exportSymbol = moduleSymbol?.getExports()?.get("export=" as ts.__String);
  if (exportSymbol === undefined) return null;
  if (exportSymbol.flags & ts.SymbolFlags.Alias)
    exportSymbol = lowerer.checker.getAliasedSymbol(exportSymbol);
  return exportSymbol;
}

/** The source file whose `module.exports =` assignment declares `symbol`. */
function moduleExportSourceFileOf(symbol: ts.Symbol): ts.SourceFile | null {
  for (const decl of symbol.declarations) {
    if (
      ts.isBinaryExpression(decl) &&
      isModuleExportsAccess(decl.left) &&
      ts.isExpressionStatement(decl.parent) &&
      ts.isSourceFile(decl.parent.parent)
    )
      return decl.getSourceFile();
  }
  return null;
}

/** One hop from a wrapper's export= symbol to the value it re-exports
 * (`module.exports = require(...)` or `= <split binding>`), or null. A
 * wrapper with live members owns storage for them, so it is not followed. */
function wholeReexportTargetOf(lowerer: Lowerer, symbol: ts.Symbol): ts.Symbol | null {
  const sf = moduleExportSourceFileOf(symbol);
  if (sf === null) return null;
  // A wrapper with live members owns storage for them; importers must keep
  // reading that root rather than the inner value.
  if (cjsHasLiveMemberExports(lowerer, sf)) return null;
  const whole = cjsWholeExportValueOf(sf);
  if (whole === null) return null;
  const inner = inlineProgramRequireOf(lowerer, whole.rhs);
  if (inner !== null) return wholeExportSymbolOfModule(lowerer, inner.dep);
  let rhs: ts.Expression = whole.rhs;
  while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
  if (!ts.isIdentifier(rhs)) return null;
  const rhsSymbol = lowerer.checker.getSymbolAtLocation(rhs);
  return rhsSymbol === undefined ? null : splitWholeExportSymbolOfSymbol(lowerer, rhsSymbol);
}

/** Follow split bindings and whole re-exports to the ultimate value symbol. */
function followSplitWholeTarget(lowerer: Lowerer, candidate: ts.Symbol | null): ts.Symbol | null {
  if (candidate === null) return null;
  let symbol = candidate;
  const seen = new Set<ts.Symbol>();
  for (let depth = 0; depth < 32 && !seen.has(symbol); depth++) {
    seen.add(symbol);
    const next =
      splitWholeExportSymbolOfSymbol(lowerer, symbol) ?? wholeReexportTargetOf(lowerer, symbol);
    if (next === null) break;
    symbol = next;
  }
  return symbol;
}

/** The target whole-export symbol behind `module.exports = <split binding>`,
 * letting importers of that wrapper resolve to the real value symbol. */
export function splitWholeExportAliasTargetOf(
  lowerer: Lowerer,
  symbol: ts.Symbol,
): ts.Symbol | null {
  const storage = splitWholeExportStorageSymbolOf(lowerer, symbol);
  if (storage !== null) return followSplitWholeTarget(lowerer, storage);
  const direct = followSplitWholeTarget(lowerer, splitWholeExportSymbolOfSymbol(lowerer, symbol));
  if (direct !== null) return direct;
  return followSplitWholeTarget(lowerer, wholeReexportTargetOf(lowerer, symbol));
}

/** The first read of a split binding that code before its assignment can
 * reach, using the same reachability model as ordinary require bindings. */
export function splitRequireEarlyReadOf(
  lowerer: Lowerer,
  binding: SplitRequireBinding,
): ts.Identifier | null {
  const sf = ts.getSourceFileOfNode(binding.decl);
  const stmt = binding.assign.parent;
  // `binding` was recognized only from a top-level `m = require(...)`
  // statement, so the statement index is always present.
  const index = sf.statements.nodes.indexOf(stmt as ts.ExpressionStatement);
  return requireBindingEarlyUse7(lowerer.program, sf, index, binding.decl, []);
}

/** A `require("<literal>")` call of the CommonJS global in a CommonJS JS
 * file whose target is a compiled program module (relative, aliased, or an
 * opted-in --npm-static package). Builtins, JSON documents and
 * createRequire bindings answer null: their own lowerings own them. */
export function inlineProgramRequireOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): InlineRequire | null {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression)) return null;
  const spec = requireSpecOf(e);
  if (spec === null || canonicalBuiltinModule(spec) !== null) return null;
  const sf = ts.getSourceFileOfNode(e);
  if (!isCjsJsFile(sf, lowerer.program)) return null;
  if (!isCjsRequireGlobal(lowerer, e.expression)) return null;
  if (createRequireCalleeFileOf(lowerer, e.expression) !== null) return null;
  const dep =
    lowerer.facts.importedModule(sf, spec, "require") ??
    lowerer.facts.npmStaticModule(sf, spec, "require");
  if (!dep || dep.isDeclarationFile || dep.fileName.endsWith(".json")) return null;
  return { call: e, spec, dep };
}

/** Where the program evaluates the export of the CommonJS module `dep`:
 * Node reads `module.exports` at every `require()` call that names it, and
 * once for all of its ES-module imports together. */
export interface CjsExportEvaluations {
  /** `require()` calls naming the module at the top level of a module. */
  requires: number;
  /** A `require()` call that can run more than once (inside a function or
   * a loop), or two of them in one module. */
  repeats: boolean;
  /** An ES-module import, export-from or `import()` names the module. */
  imported: boolean;
}

export function cjsExportEvaluations(lowerer: Lowerer, dep: ts.SourceFile): CjsExportEvaluations {
  const found: CjsExportEvaluations = { requires: 0, repeats: false, imported: false };
  const names = (from: ts.SourceFile, spec: string, kind: "import" | "require"): boolean =>
    (lowerer.facts.importedModule(from, spec, kind) ??
      lowerer.facts.npmStaticModule(from, spec, kind)) === dep;
  for (const sf of lowerer.program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    let here = 0;
    ts.walkPreorder(sf, (node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier !== undefined &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        if (names(sf, node.moduleSpecifier.text, "import")) found.imported = true;
        return undefined;
      }
      if (!ts.isCallExpression(node)) return undefined;
      const argument = node.arguments.nodes[0];
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        argument !== undefined &&
        ts.isStringLiteralLike(argument)
      ) {
        if (names(sf, argument.text, "import")) found.imported = true;
        return undefined;
      }
      const spec = requireSpecOf(node);
      if (spec === null || !names(sf, spec, "require")) return undefined;
      for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent)
        if (
          ts.isFunctionLike(p) ||
          ts.isForStatement(p) ||
          ts.isForOfStatement(p) ||
          ts.isForInStatement(p) ||
          ts.isWhileStatement(p) ||
          ts.isDoStatement(p)
        )
          found.repeats = true;
      here += 1;
      found.requires += 1;
      return undefined;
    });
    if (here > 1) found.repeats = true;
  }
  return found;
}

/** Whether the lowering gives every evaluation of an accessor-exporting
 * module's export (npm-static-cjs-exports-accessor.ts) the value Node
 * gives it: `require()` calls that each run once and sit in different
 * modules (each keeps a value of its own, accessorRequirerSlot), or
 * ES-module imports alone (Node reads the export once for all of them). */
export function accessorExportIsExact(evaluations: CjsExportEvaluations): boolean {
  return !evaluations.repeats && (!evaluations.imported || evaluations.requires === 0);
}

/** The storage of what `require()` of the accessor-exporting module `dep`
 * answered in the module `from`: Node runs the getter for every
 * `require()`, so each requiring module holds a value of its own. Null for
 * any other pair, and for a module the program only imports (its importers
 * share the one read Node makes). */
export function accessorRequirerSlot(
  lowerer: Lowerer,
  from: ts.SourceFile,
  dep: ts.SourceFile,
): IrGlobal | null {
  if (from === dep || !npmStaticAccessorExport(dep.fileName)) return null;
  const slots = lowerer.accessorRequirerSlots;
  const key = `${from.fileName}\0${dep.fileName}`;
  const known = slots.get(key);
  if (known !== undefined) return known;
  const whole = cjsWholeExportValueOf(dep);
  const exported = whole === null ? undefined : lowerer.globalsByDeclNode.get(whole.assign);
  const evaluations = cjsExportEvaluations(lowerer, dep);
  let slot: IrGlobal | null = null;
  if (exported !== undefined && accessorExportIsExact(evaluations) && !evaluations.imported) {
    const id = keyedHelperName(lowerer, "%g.%required", key);
    slot = lowerer.globalsList.find((g) => g.id === id) ?? null;
    if (slot === null) {
      slot = { id, name: id.slice(3), type: exported.type, mutable: true };
      lowerer.globalsList.push(slot);
    }
  }
  slots.set(key, slot);
  return slot;
}

/** The statements that give the module `from` its own value of the
 * accessor-exporting module `dep` at a `require()`: the value the module's
 * load stored for its first requirer, and one more call of the getter for
 * every later one. Empty when the pair has no slot. */
export function accessorRequirerAssign(
  lowerer: Lowerer,
  from: ts.SourceFile,
  dep: ts.SourceFile,
  loc: SrcLoc,
): IrStmt[] {
  const slot = accessorRequirerSlot(lowerer, from, dep);
  const whole = cjsWholeExportValueOf(dep);
  const exported = whole === null ? undefined : lowerer.globalsByDeclNode.get(whole.assign);
  if (slot === null || whole === null || exported === undefined) return [];
  // The respelled export is the loader's decision over calls of the getter
  // (exportReads): whichever way it goes, its value is one call of the
  // getter, and the branch a falsy read takes is that call alone.
  let call: ts.Expression = whole.rhs;
  while (
    ts.isParenthesizedExpression(call) ||
    ts.isConditionalExpression(call) ||
    (ts.isBinaryExpression(call) && call.operatorToken.kind === ts.SyntaxKind.CommaToken)
  )
    call = ts.isParenthesizedExpression(call)
      ? call.expression
      : ts.isConditionalExpression(call)
        ? call.whenFalse
        : call.right;
  const takenId = keyedHelperName(lowerer, "%g.%requiredOnce", dep.fileName);
  if (!lowerer.globalsList.some((g) => g.id === takenId))
    lowerer.globalsList.push({ id: takenId, name: takenId.slice(3), type: BOOL, mutable: true });
  const again = lowerer.coerceInto(call, lowerer.lowerExpr(call), slot.type);
  return [
    {
      kind: "if",
      cond: { kind: "varRef", localId: takenId, type: BOOL, loc },
      then: [{ kind: "assign", localId: slot.id, value: again, loc }],
      else_: [
        {
          kind: "assign",
          localId: takenId,
          value: { kind: "boolLit", value: true, type: BOOL, loc },
          loc,
        },
        {
          kind: "assign",
          localId: slot.id,
          value: { kind: "varRef", localId: exported.id, type: exported.type, loc },
          loc,
        },
      ],
      loc,
    },
  ];
}

/** The `module.exports = <literal>` assignment a top-level `exports =
 * module.exports = <literal>` reset carries: the fresh-exports reset the
 * statement lowering treats as a no-op, not a run-time replacement. */
function freshExportsResetAssignmentOf(stmt: ts.Statement): ts.Expression | null {
  if (!ts.isExpressionStatement(stmt)) return null;
  const outer = stmt.expression;
  if (!ts.isBinaryExpression(outer) || outer.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
    return null;
  if (!ts.isIdentifier(outer.left) || outer.left.text !== "exports") return null;
  const inner = outer.right;
  return ts.isBinaryExpression(inner) &&
    inner.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    isModuleExportsAccess(inner.left)
    ? inner
    : null;
}

/** The kept (last, not discarded) top-level `module.exports = <value>` of a
 * CommonJS module whose whole export is a single value, or null when its
 * exports are a table: member exports only, or a literal / const-literal /
 * Proxy-over-literal table. */
export function cjsWholeExportValueOf(
  sf: ts.SourceFile,
): { assign: ts.BinaryExpression; rhs: ts.Expression } | null {
  let kept: ts.BinaryExpression | null = null;
  for (const stmt of sf.statements.nodes) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (cjs?.kind === "table" && cjsExportDiscardReason(stmt) === null) kept = cjs.expr;
  }
  if (kept === null) return null;
  // esbuild's getter table is an export TABLE: `__export(T, {...})` defines
  // the members on T, and `module.exports = T` names it, so requiring
  // modules read its members like a `module.exports = {...}` table rather
  // than one whole value.
  if (cjsGetterTableOf(sf)?.install === kept) return null;
  let rhs: ts.Expression = kept.right;
  while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
  if (ts.isObjectLiteralExpression(rhs) || cjsExportTargetLiteral(rhs, sf) !== null) return null;
  return { assign: kept, rhs };
}

/** The `module.exports = <value>` writes of a CommonJS module whose whole
 * export is chosen at run time — a UMD wrapper's body or an arm of a
 * condition — when every write replaces the whole export with a value this
 * build can carry checked-dynamically: an inline require of a single-value
 * program module, or an expression whose type converts to the checked-
 * dynamic tree. Node's require and default import answer whatever the
 * executed write left in `module.exports`, so one module-level slot holds
 * that value (registered by collectGlobals) and every write stores into it.
 * Member exports and `exports` rebindings keep their existing treatment:
 * the slot replaces the whole object, so a member write through the old
 * object is not the same thing. Null when the module has no such write or
 * when any export write falls outside that shape. */
export function cjsRuntimeWholeExportValueWritesOf(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  depth = 0,
): ts.BinaryExpression[] | null {
  if (depth > 32) return null;
  // A top-level whole-export statement keeps its own treatment (alias
  // plumbing for a value, member slots for a chosen table). A member written
  // through `module.exports` itself is different: it lands on whatever value
  // the whole-export writes chose, which is the slot this function fills
  // (React's `module.exports.default = module.exports` after an
  // environment-dependent function export). The walker below accepts that
  // member write; only the other top-level export shapes bail here.
  if (
    sf.statements.nodes.some((stmt) => {
      const cjs = cjsExportAssignmentOf(stmt);
      if (cjs === null) return false;
      return !(
        cjs.kind === "member" &&
        ts.isPropertyAccessExpression(cjs.expr.left) &&
        isCjsModuleExports(lowerer, cjs.expr.left.expression)
      );
    })
  )
    return null;
  if (!ts.sourceTextIncludes(sf, "module.exports")) return null;
  const writes: ts.BinaryExpression[] = [];
  let conforms = true;
  ts.walkPreorder(sf, (node) => {
    if (!conforms) return "stop";
    if (!ts.isBinaryExpression(node)) return undefined;
    // A member export, an `exports` rebinding, or a member write through
    // `module.exports` needs the exports object itself; leave those shapes
    // to the fences they already have. The one exception is a plain member
    // write through `module.exports` in a module whose whole export a
    // run-time write chooses (a UMD function export with members attached,
    // `module.exports.unload = unload`): the slot holds the value the
    // whole-export write stored, so the member write lands on that value's
    // own property. Comparisons read the objects and do not change the
    // export, so they stay.
    const operator = node.operatorToken.kind;
    const assigns =
      operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
    const memberThroughModuleExports =
      ts.isPropertyAccessExpression(node.left) && isCjsModuleExports(lowerer, node.left.expression);
    if (
      assigns &&
      !isModuleExportsAccess(node.left) &&
      !(memberThroughModuleExports && operator === ts.SyntaxKind.EqualsToken) &&
      (isCjsExportsIdentifier(lowerer, node.left) ||
        (ts.isPropertyAccessExpression(node.left) &&
          (isCjsModuleExports(lowerer, node.left.expression) ||
            isCjsExportsIdentifier(lowerer, node.left.expression))))
    ) {
      conforms = false;
      return "stop";
    }
    if (
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExportsAccess(node.left) &&
      // The statement lowering stores this assignment (a UMD body or a
      // condition's arm). A write nested inside another expression keeps
      // its existing refusal instead of filling a slot its producer never
      // reaches.
      runtimeWholeExportWriteStatementOf(node) !== null
    ) {
      if (!cjsRuntimeWholeExportValueRhs(lowerer, node.right, depth)) {
        conforms = false;
        return "stop";
      }
      writes.push(node);
    }
    return undefined;
  });
  return conforms && writes.length > 0 ? writes : null;
}

/** The expression statement a run-time `module.exports = value` write is,
 * through parentheses and comma lists, or null when the write is nested in
 * another expression (where the statement lowering does not store it).
 *
 * A write that is reached through the RIGHT operand of a short circuit
 * (`cond && (module.exports = value)`, or a comma list among which one element
 * is the write, the shape a bundler emits for an environment-dependent
 * export) is also a whole-export write of the statement: Node stores the value
 * when the operator evaluates its right operand, and the statement lowering
 * stores it in the module's export slot under the same condition. A write that
 * is the LEFT operand runs unconditionally but makes the statement's value
 * depend on it, so it keeps its refusal. A bare comma list that a short
 * circuit does not select reaches the statement unconditionally, which the
 * conditional lowering does not represent; it keeps its refusal too. */
function runtimeWholeExportWriteStatementOf(node: ts.Node): ts.ExpressionStatement | null {
  let current: ts.Node = node;
  let viaShortCircuit = false;
  let viaComma = false;
  for (;;) {
    while (current.parent !== undefined && ts.isParenthesizedExpression(current.parent))
      current = current.parent;
    const parent = current.parent;
    if (
      parent !== undefined &&
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.CommaToken
    ) {
      viaComma = true;
      current = parent;
      continue;
    }
    if (
      parent !== undefined &&
      ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      // A write the operator evaluates on its left runs unconditionally and
      // makes the statement's value depend on it; the conditional lowering
      // does not represent that, so keep the nested-replacement refusal.
      if (parent.left === current) return null;
      if (parent.right !== current) return null;
      viaShortCircuit = true;
      current = parent;
      continue;
    }
    // A bare comma list that no short circuit selects reaches the statement
    // unconditionally, which the conditional lowering does not represent.
    if (
      parent === undefined ||
      !ts.isExpressionStatement(parent) ||
      parent.expression !== current ||
      (viaComma && !viaShortCircuit)
    )
      return null;
    // The short-circuit form is a module statement: the conditional lowering
    // runs it at the module's top level, and only the write that statement's
    // own lowering stores is a whole-export write. A write the statement's
    // short circuit does not select (an operand of a further `&&`, a second
    // whole export in the same list) keeps its nested-replacement refusal.
    if (viaShortCircuit || viaComma) {
      if (!ts.isSourceFile(parent.parent)) return null;
      const conditional = conditionalWholeExportWriteOf(parent.expression);
      if (conditional === null || conditional.write !== node) return null;
    }
    return parent;
  }
}

function stripExportParens(e: ts.Expression): ts.Expression {
  let value = e;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  return value;
}

/** The elements of a comma expression in evaluation order. */
function commaElements(e: ts.Expression, out: ts.Expression[]): void {
  const value = stripExportParens(e);
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.CommaToken) {
    commaElements(value.left, out);
    commaElements(value.right, out);
    return;
  }
  out.push(value);
}

/** The `cond && (…)` / `cond || (…)` expression statement shape that selects a
 * whole-export write: the short circuit's right operand is the write itself or
 * a comma list with exactly one `module.exports = value` element among it. The
 * statement lowering evaluates the condition once, then the right operand's
 * elements in order when Node's short-circuit evaluation reaches them, storing
 * the write's value in the module's export slot at the write's position.
 * Null for every other expression (a write under `??`, a ternary, a call
 * argument, or a short circuit with more than one whole-export write keeps
 * its existing refusal: the statement's representation there has not been
 * built). */
export interface ConditionalWholeExportWrite {
  op: "&&" | "||";
  condition: ts.Expression;
  /** The right operand's elements in evaluation order. */
  elements: ts.Expression[];
  /** The element index holding the whole-export write. */
  writeIndex: number;
  write: ts.BinaryExpression;
}

export function conditionalWholeExportWriteOf(
  expr: ts.Expression,
): ConditionalWholeExportWrite | null {
  const e = stripExportParens(expr);
  if (!ts.isBinaryExpression(e)) return null;
  const operator = e.operatorToken.kind;
  if (operator !== ts.SyntaxKind.AmpersandAmpersandToken && operator !== ts.SyntaxKind.BarBarToken)
    return null;
  const elements: ts.Expression[] = [];
  commaElements(e.right, elements);
  let writeIndex = -1;
  let write: ts.BinaryExpression | null = null;
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i]!;
    if (
      ts.isBinaryExpression(element) &&
      element.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExportsAccess(element.left)
    ) {
      if (write !== null) return null;
      write = element;
      writeIndex = i;
    }
  }
  if (write === null) return null;
  return {
    op: operator === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
    condition: e.left,
    elements,
    writeIndex,
    write,
  };
}

/** Whether one run-time whole-export write's value converts to the
 * checked-dynamic tree: an inline require of a single-value program module
 * (the value Node's require answers), or an expression whose mapped type
 * dynFrom can carry. A table module's exports object has no static value,
 * so a branch requiring one keeps the conditional-table path. */
function cjsRuntimeWholeExportValueRhs(
  lowerer: Lowerer,
  rhs: ts.Expression,
  depth: number,
): boolean {
  const req = inlineProgramRequireOf(lowerer, rhs);
  if (req !== null) {
    if (cjsNamespaceModule(lowerer, req.dep)) return false;
    return (
      cjsWholeExportValueOf(req.dep) !== null ||
      cjsRuntimeWholeExportValueWritesOf(lowerer, req.dep, depth + 1) !== null
    );
  }
  const t = lowerer.mapTypeOf(lowerer.typeOf(rhs));
  return t !== null && t.kind !== "void" && lowerer.dynConvertible(t);
}

/** The first `module.exports = <value>` of a CommonJS module that is not a
 * top-level statement: inside a function (a UMD wrapper's body) or in an arm
 * of a condition. The value is chosen when the module runs, so the module's
 * static export table does not hold it, and the statement itself is refused
 * where it would run (lowerExprStatement). Null when the module has none. */
export function cjsNestedExportReplacementOf(sf: ts.SourceFile): ts.BinaryExpression | null {
  let found: ts.BinaryExpression | null = null;
  for (const stmt of sf.statements.nodes) {
    const top = cjsExportAssignmentOf(stmt)?.expr ?? freshExportsResetAssignmentOf(stmt);
    ts.walkPreorder(stmt, (node) => {
      if (
        node !== top &&
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isModuleExportsAccess(node.left)
      ) {
        found = node;
        return "stop";
      }
      return undefined;
    });
    if (found !== null) break;
  }
  return found;
}

/** The whole-export assignments of a CommonJS module that choose between
 * statically known export tables when the module runs — the shape
 * react/index.js has:
 *
 *   if (process.env.NODE_ENV === "production") {
 *     module.exports = require("./prod.cjs");
 *   } else {
 *     module.exports = require("./dev.cjs");
 *   }
 *
 * Every assignment to `module.exports` in the file must be an inline require
 * of a program module whose own exports are a static table. The module's
 * export globals then take their values from the branch that ran, so
 * importers read the same members Node answers. The tables need not name the
 * same members: React 19's development build exports `act` and
 * `captureOwnerStack`, which its production build does not, so `names` is
 * the union over the arms and a member an arm's table lacks stays undefined
 * when that arm runs, as it is in Node. `ownNames` is the table of the arm a
 * target stands for. Null when the file has no such assignment or when one
 * resolves to anything else (a computed object, a function, an object
 * literal). */
export function cjsConditionalWholeExportTargetsOf(
  lowerer: Lowerer,
  sf: ts.SourceFile,
):
  | {
      assign: ts.BinaryExpression;
      req: InlineRequire;
      names: string[];
      ownNames: string[];
    }[]
  | null {
  // A top-level whole-export statement keeps its own treatment (a pure
  // re-export resolves through the target module's own table).
  if (sf.statements.nodes.some((stmt) => cjsExportAssignmentOf(stmt) !== null)) return null;
  const found: { assign: ts.BinaryExpression; req: InlineRequire }[] = [];
  ts.walkPreorder(sf, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExportsAccess(node.left)
    ) {
      const req = inlineProgramRequireOf(lowerer, node.right);
      if (req === null || !cjsNamespaceModule(lowerer, req.dep)) return "stop";
      found.push({ assign: node, req });
    }
    return undefined;
  });
  if (found.length < 2) return null;
  const first = cjsWholeExportMemberNamesOf(lowerer, found[0]!.req.dep);
  if (first === null) return null;
  const union = [...first];
  const seen = new Set(first);
  const ownNames = [first];
  for (const { req } of found.slice(1)) {
    const names = cjsWholeExportMemberNamesOf(lowerer, req.dep);
    if (names === null) return null;
    ownNames.push(names);
    for (const name of names)
      if (!seen.has(name)) {
        seen.add(name);
        union.push(name);
      }
  }
  return found.map((entry, index) => ({
    ...entry,
    names: union,
    ownNames: ownNames[index]!,
  }));
}

/** The member names a module exports, as a conditional whole export's
 * branch answers them. A module whose export writes are top-level
 * statements answers its static table's names; one that attaches them
 * inside a wrapper (react.development.js's `if (…) { (function() {
 * exports.x = … })(); }`) answers the checker's export list, which names
 * exactly the members it exports. */
function cjsWholeExportMemberNamesOf(lowerer: Lowerer, dep: ts.SourceFile): string[] | null {
  const table = cjsTableExportNamesInOrder(lowerer, dep);
  if (table !== null && table.length > 0) return table;
  const target = cjsNamespaceTargetOf(lowerer, dep) ?? dep;
  const moduleSym = lowerer.checker.getSymbolAtLocation(target);
  if (moduleSym === undefined) return table;
  const names = lowerer.checker
    .getExportsOfModule(moduleSym)
    .map((symbol) => ts.symbolName(symbol))
    .filter((name) => name !== "export=");
  return names.length > 0 ? names : table;
}

/** One module-local variable whose whole value is a `require()` chosen at
 * run time among statically known export tables — react-dom/server.node.js's
 *
 *   var l, s;
 *   if (process.env.NODE_ENV === 'production') { l = require('./a'); … }
 *   else { l = require('./b'); … }
 *   exports.renderToString = l.renderToString;
 *
 * Every write is such a require, every target names the same members, and
 * the writes cover every path through one top-level if/else chain. Each
 * member then has one slot the executed write fills from the table it
 * required, and a `l.member` read after the write answers that slot — the
 * value Node's `l.member` answers. The slot also follows the table's later
 * writes of that member, since `l` is the table's own exports object. A read
 * the executed path reaches before the write sees Node's uninitialized
 * `undefined`, and `l.member` throws its TypeError; the slot model has no
 * uninitialized state, so such a read throws that TypeError itself. */
export interface CjsConditionalAlias {
  symbol: ts.Symbol;
  decl: ts.VariableDeclaration;
  writes: { assign: ts.BinaryExpression; req: InlineRequire }[];
  /** The members every target table exports, in the first table's order. */
  names: string[];
  /** The top-level statement index of the if/else chain the writes live in. */
  branchIndex: number;
}

/** The conditional module alias a symbol names, or null (cached). */
export function cjsConditionalAliasOf(
  lowerer: Lowerer,
  symbol: ts.Symbol,
): CjsConditionalAlias | null {
  const cached = lowerer.cjsConditionalAliases.get(symbol);
  if (cached !== undefined) return cached;
  const result = computeConditionalAlias(lowerer, symbol);
  lowerer.cjsConditionalAliases.set(symbol, result);
  return result;
}

function computeConditionalAlias(lowerer: Lowerer, symbol: ts.Symbol): CjsConditionalAlias | null {
  const declarations = symbol.declarations.filter(ts.isVariableDeclaration);
  if (declarations.length !== 1) return null;
  const decl = declarations[0]!;
  // The alias is an UNINITIALIZED top-level binding: `var l, s;` — the
  // writes below are its only values.
  if (decl.initializer !== undefined || !ts.isIdentifier(decl.name)) return null;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) !== 0) return null;
  const stmt = list.parent;
  if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return null;
  const sf = ts.getSourceFileOfNode(decl);
  if (!isCjsJsFile(sf, lowerer.program)) return null;
  if (!ts.sourceTextIncludes(sf, "require")) return null;
  const writes: { assign: ts.BinaryExpression; req: InlineRequire }[] = [];
  const readNames = new Set<string>();
  let conforms = true;
  ts.walkPreorder(sf, (node) => {
    if (!conforms) return "stop";
    if (!ts.isIdentifier(node) || node.text !== decl.name.text) return undefined;
    // The declaration itself is not a read of a value.
    if (node === decl.name) return undefined;
    if (symbolOfIdentifierValue(lowerer, node) !== symbol) return undefined;
    const target = writeTargetOf(node);
    if (target === null) {
      // Reads of the variable are `l.member` values, which the alias slots
      // answer. The variable itself has no storage, so any other use
      // (`typeof l`, `l[k]`, a call `l.f()` that passes `l` as its receiver,
      // a member write) keeps the ordinary treatment.
      const member = conditionalAliasMemberValueRead(node);
      if (member === null) {
        conforms = false;
        return "stop";
      }
      readNames.add(member);
      // Reads must run at the module's own top level: one inside a function
      // may run before the branch did.
      let inFunction = false;
      for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent) {
        if (ts.isSourceFile(p)) break;
        if (ts.isFunctionLike(p)) inFunction = true;
      }
      if (inFunction) {
        conforms = false;
        return "stop";
      }
      return undefined;
    }
    // Every write must be the plain left side of `l = require("<literal>")`
    // naming a table module: that is the one write the slot model can take
    // apart into its members.
    if (
      !ts.isBinaryExpression(target) ||
      target.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      target.left !== node
    ) {
      conforms = false;
      return "stop";
    }
    const req = inlineProgramRequireOf(lowerer, target.right);
    if (req === null || !cjsNamespaceModule(lowerer, req.dep)) {
      conforms = false;
      return "stop";
    }
    writes.push({ assign: target, req });
    return undefined;
  });
  if (!conforms || writes.length < 2) return null;
  // The slot model has no uninitialized state: a read the executed path
  // reaches before the write must throw Node's TypeError itself, which needs
  // the writes to assign the variable on every path (an if/else chain whose
  // arms each write it) so that a read after the chain always has a slot.
  if (!conditionalAliasWritesCoverPaths(writes)) return null;
  const branchIndex = topLevelStatementIndexOf(writes[0]!.assign);
  if (branchIndex < 0) return null;
  // Every target must export the same members: a member only some branch
  // exports is absent (undefined) on the others in Node, which one slot
  // shared by the branches cannot answer.
  const first = cjsWholeExportMemberNamesOf(lowerer, writes[0]!.req.dep);
  if (first === null) return null;
  for (const { req } of writes) {
    const names = cjsWholeExportMemberNamesOf(lowerer, req.dep);
    if (names === null || names.length !== first.length) return null;
    const have = new Set(names);
    if (first.some((name) => !have.has(name))) return null;
  }
  // A member no table exports reads undefined in Node; it has no slot.
  for (const name of readNames) if (!first.includes(name)) return null;
  return { symbol, decl, writes, names: first, branchIndex };
}

/** The member name when `ident` is the object of a plain `ident.member` read
 * whose value is all the program uses: not written, deleted, called (a call
 * passes the object as `this`), or constructed. Null for every other use. */
function conditionalAliasMemberValueRead(ident: ts.Identifier): string | null {
  const access = ident.parent;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.expression !== ident ||
    access.questionDotToken !== undefined ||
    !ts.isIdentifier(access.name)
  )
    return null;
  if (writeTargetOf(access) !== null) return null;
  // `(l.f)()` still passes `l` as the receiver.
  let outer: ts.Node = access;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const user = outer.parent;
  if (ts.isDeleteExpression(user)) return null;
  if ((ts.isCallExpression(user) || ts.isNewExpression(user)) && user.expression === outer)
    return null;
  if (ts.isTaggedTemplateExpression(user) && user.tag === outer) return null;
  return access.name.text;
}

/** Whether the alias's writes leave it assigned on every path: each is a
 * direct statement of an arm of one top-level if/else chain, and every arm
 * of that chain writes it (the chain ends in a plain else). Anything the
 * check cannot prove — a loop, a nested conditional, separate if statements
 * — keeps the variable on its ordinary treatment. */
function conditionalAliasWritesCoverPaths(
  writes: { assign: ts.BinaryExpression; req: InlineRequire }[],
): boolean {
  let topIf: ts.IfStatement | null = null;
  const writtenArms = new Set<ts.Statement>();
  for (const { assign } of writes) {
    const arm = directIfArmOf(assign);
    if (arm === null) return false;
    if (topIf !== null && arm.topIf !== topIf) return false;
    topIf = arm.topIf;
    writtenArms.add(arm.arm);
  }
  const arms = terminalArmsOf(topIf!);
  return arms !== null && arms.every((arm) => writtenArms.has(arm));
}

/** The arm of a top-level if/else chain that directly contains a write
 * statement, when every step from the write up to the chain is a statement
 * list (no nested conditional, loop, or function body). */
function directIfArmOf(
  write: ts.BinaryExpression,
): { topIf: ts.IfStatement; arm: ts.Statement } | null {
  const stmt = write.parent;
  if (!ts.isExpressionStatement(stmt) || stmt.expression !== write) return null;
  const holder = stmt.parent;
  const arm = ts.isBlock(holder) ? holder : stmt;
  const owner = ts.isBlock(holder) ? holder.parent : holder;
  if (!ts.isIfStatement(owner)) return null;
  // Else-if links climb through the chain to the statement the module runs.
  let top: ts.Statement = owner;
  while (!ts.isSourceFile(top.parent)) {
    if (!ts.isIfStatement(top.parent) || top.parent.elseStatement !== top) return null;
    top = top.parent;
  }
  return ts.isIfStatement(top) ? { topIf: top, arm } : null;
}

/** The arms of an if/else chain when every path through it lands in one of
 * them (the chain ends in a plain else), or null when a path falls through. */
function terminalArmsOf(ifStmt: ts.IfStatement): ts.Statement[] | null {
  const arms: ts.Statement[] = [];
  let current: ts.IfStatement = ifStmt;
  for (;;) {
    arms.push(current.thenStatement);
    const otherwise = current.elseStatement;
    if (otherwise === undefined) return null;
    if (ts.isIfStatement(otherwise)) {
      current = otherwise;
      continue;
    }
    arms.push(otherwise);
    return arms;
  }
}

/** Whether a member read of a conditional alias runs after the write that
 * fills its slots. A read before the chain, or in an arm before that arm's
 * write (a later nested statement in the arm is still after it), runs while
 * Node's variable is undefined, so the read must throw its TypeError rather
 * than answer a slot. */
function conditionalAliasReadFollowsWrite(read: ts.Node, alias: CjsConditionalAlias): boolean {
  if (topLevelStatementIndexOf(read) > alias.branchIndex) return true;
  const first = directIfArmOf(alias.writes[0]!.assign);
  if (first === null) return false;
  const arms = terminalArmsOf(first.topIf);
  if (arms === null) return false;
  let arm: ts.Statement | undefined;
  for (let node: ts.Node | undefined = read; node !== undefined; node = node.parent) {
    if (arms.includes(node as ts.Statement)) {
      arm = node as ts.Statement;
      break;
    }
    if (ts.isSourceFile(node)) break;
  }
  if (arm === undefined) return false;
  // Only the write of the arm the read runs in precedes it: a read in the
  // other arm runs on a path that never wrote. The write statement must end
  // before the read starts, which covers reads nested in constructs after it.
  for (const entry of alias.writes) {
    const written = directIfArmOf(entry.assign);
    if (written === null || written.arm !== arm) continue;
    const stmt = entry.assign.parent;
    if (stmt === undefined) continue;
    return stmt.end <= ts.tokenStartOfNode(read);
  }
  return false;
}

/** The module statement a node sits in (the index of the top-level
 * statement whose span contains it), or -1 outside the file's statements. */
function topLevelStatementIndexOf(node: ts.Node): number {
  const sf = ts.getSourceFileOfNode(node);
  const stmts = sf.statements.nodes;
  const pos = ts.tokenStartOfNode(node);
  for (let i = 0; i < stmts.length; i++) if (stmts[i]!.end > pos) return i;
  return stmts.length - 1;
}

/** The alias a `l = require("./x")` assignment statement writes, or null. */
export function cjsConditionalAliasWriteOf(
  lowerer: Lowerer,
  assign: ts.BinaryExpression,
): CjsConditionalAlias | null {
  if (assign.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(assign.left))
    return null;
  const symbol = symbolOfIdentifierValue(lowerer, assign.left);
  if (symbol === undefined) return null;
  const alias = cjsConditionalAliasOf(lowerer, symbol);
  if (alias === null || !alias.writes.some((entry) => entry.assign === assign)) return null;
  return alias;
}

/** What a `l.<name>` read of a conditional module alias answers: the slot a
 * preceding write filled, or, for a read the executed path reaches before the
 * write, Node's TypeError for a member read of its still-undefined variable.
 * Null when the read is not such an alias member read. */
export type CjsConditionalAliasMemberRead = { slot: IrGlobal } | { throwMessage: string };

export function cjsConditionalAliasMemberReadOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
  name: string,
): CjsConditionalAliasMemberRead | null {
  const symbol = symbolOfIdentifierValue(lowerer, ident);
  if (symbol === undefined) return null;
  const alias = cjsConditionalAliasOf(lowerer, symbol);
  if (alias === null || !alias.names.includes(name)) return null;
  const slot = lowerer.cjsConditionalAliasGlobals.get(symbol)?.get(name);
  if (slot === undefined) return null;
  if (!conditionalAliasReadFollowsWrite(ident, alias))
    return { throwMessage: `Cannot read properties of undefined (reading '${name}')` };
  return { slot };
}

/** The table behind pure CommonJS re-exports (inline, initialized, or split
 * require bindings). Member reads use the original table's symbols, while
 * each require still initializes its own wrapper at its source position. */
export function cjsNamespaceTargetOf(lowerer: Lowerer, dep: ts.SourceFile): ts.SourceFile | null {
  const cached = lowerer.cjsNamespaceTargets.get(dep);
  if (cached !== undefined) return cached;
  // A pure forwarding cycle has no terminal table. Mark this module before
  // following its edge so revisiting it terminates the search.
  lowerer.cjsNamespaceTargets.set(dep, null);
  // A module whose whole export a run-time write chooses is a single value,
  // not a static table — unless every write forwards a static export table,
  // which is the conditional-table shape its importers still read through
  // member slots. The syntactic tests keep this independent of the order
  // modules register their globals in; a write the checked-dynamic slot
  // cannot carry keeps its own refusal when the value is read.
  const whole = cjsWholeExportValueOf(dep);
  if (
    whole === null &&
    cjsNestedExportReplacementOf(dep) !== null &&
    cjsConditionalWholeExportTargetsOf(lowerer, dep) === null
  )
    return null;
  if (whole === null) {
    lowerer.cjsNamespaceTargets.set(dep, dep);
    return dep;
  }
  if (cjsHasLiveMemberExports(lowerer, dep)) return null;
  let inner: InlineRequire | null = inlineProgramRequireOf(lowerer, whole.rhs);
  if (inner === null && ts.isIdentifier(whole.rhs)) {
    const symbol = lowerer.checker.getSymbolAtLocation(whole.rhs);
    const decl = symbol?.declarations.find(ts.isVariableDeclaration);
    if (decl !== undefined) {
      inner =
        splitRequireBindingOf(lowerer, decl) ??
        (decl.initializer !== undefined &&
        (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0
          ? inlineProgramRequireOf(lowerer, decl.initializer)
          : null);
    }
  }
  const target = inner === null ? null : cjsNamespaceTargetOf(lowerer, inner.dep);
  lowerer.cjsNamespaceTargets.set(dep, target);
  return target;
}

/** True when `dep`'s exports resolve to a static table. */
export function cjsNamespaceModule(lowerer: Lowerer, dep: ts.SourceFile): boolean {
  return cjsNamespaceTargetOf(lowerer, dep) !== null;
}

/** An inline program-module require over a table module (member reads and
 * member calls resolve through it), or null. */
export function inlineNamespaceRequireOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): InlineRequire | null {
  const req = inlineProgramRequireOf(lowerer, expr);
  return req !== null && cjsNamespaceModule(lowerer, req.dep) ? req : null;
}

/** `value` evaluated after the required module's run-once %init (and its
 * module-registry link) at the require's own position. */
export function withRequireInit(lowerer: Lowerer, req: InlineRequire, value: IrExpr): IrExpr {
  // Every inline program require is a preflight module edge, so its module
  // has an initializer; never read its exports without evaluating it.
  if (!lowerer.initNameOf.has(req.dep)) {
    lowerer.unsupported(
      "SC1090",
      req.call,
      `require() of '${req.spec}' here (the module is not part of the compiled module order)`,
    );
  }
  const init = lowerer.requireInitStmt(req.spec, req.call);
  if (init === null) return value;
  return { kind: "seqExpr", stmts: [init], result: value, type: value.type, loc: value.loc };
}

/** The whole-export value of `dep` read from the requirer, following
 * `module.exports = require("./y")` re-exports (the inner module already
 * evaluated inside dep's own %init). Null for table modules and for
 * whole-export shapes with no represented value. */
export function wholeExportValue(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  blame: ts.Node,
  depth = 0,
  /** The module whose `require()` names `dep`: the reader's, or the module
   * a re-export chain passed through. */
  from: ts.SourceFile = ts.getSourceFileOfNode(blame),
): IrExpr | null {
  // A module whose whole export a run-time write chooses answers the slot
  // that write filled: Node's require and default import answer whatever
  // module.exports held when the module evaluated.
  const runtimeSlot = lowerer.cjsRuntimeWholeExportValueSlotOf(dep);
  if (runtimeSlot !== null && depth <= 32)
    return { kind: "varRef", localId: runtimeSlot.id, type: DYN, loc: locOf(blame) };
  const whole = cjsWholeExportValueOf(dep);
  if (whole === null || depth > 32) return null;
  // An accessor-exporting module answers every requiring module a value of
  // its own (accessorRequirerSlot).
  {
    const own = accessorRequirerSlot(lowerer, from, dep);
    if (own !== null) return { kind: "varRef", localId: own.id, type: own.type, loc: locOf(blame) };
  }
  const inner = inlineProgramRequireOf(lowerer, whole.rhs);
  if (inner !== null) return wholeExportValue(lowerer, inner.dep, blame, depth + 1, dep);
  if (ts.isIdentifier(whole.rhs)) {
    // A binding holding a require of a module whose whole export is chosen
    // at run time has its own storage (the value that require answered).
    // Reading the binding IS the export Node copies here.
    const bindingSymbol = lowerer.resolveValueSymbol(whole.rhs);
    if (bindingSymbol !== null && lowerer.cjsRuntimeRequireBindings.has(bindingSymbol))
      return lowerer.lowerExpr(whole.rhs);
    // A source binding that is REASSIGNED in its module stores its VALUE in
    // the snapshot global keyed by this statement (collectGlobals): Node's
    // export keeps that storage, so requiring the module answers the
    // snapshot, not the later binding value the identifier resolves to.
    const slot = lowerer.globalsByDeclNode.get(whole.assign);
    if (slot !== undefined)
      return { kind: "varRef", localId: slot.id, type: slot.type, loc: locOf(blame) };
    // An identifier that is itself a required-module binding
    // (`var $gOPD = require("./gOPD"); module.exports = $gOPD`)
    // re-exports that module's whole-export value — its own binding is
    // alias plumbing with no storage to read.
    const rebound = wholeExportValueOfModuleBinding(lowerer, whole.rhs, depth + 1);
    if (rebound !== null) return rebound;
    // A split require binding (`var m; m = require("./y")`) re-exports the
    // module it names; the value is that module's whole export.
    const split = splitRequireBindingOfIdent(lowerer, whole.rhs);
    if (split !== null && wholeExportSymbolOfModule(lowerer, split.dep) !== null)
      return wholeExportValue(lowerer, split.dep, blame, depth + 1, dep);
    // Otherwise the identifier names a declaration of the exporting module
    // (or a builtin global): reading it IS the export, exactly what
    // requirer bindings alias to.
    return lowerer.lowerExpr(whole.rhs);
  }
  if (ts.isClassExpression(whole.rhs)) {
    return lowerer.classValueRef(lowerer.lowerClassExpressionInfo(whole.rhs), blame);
  }
  // Every other value shape stores its snapshot on the export assignment
  // itself (collectGlobals' export slot). The declaration spelling
  // (`var x = module.exports = <value>`) registers that same slot: `x` is
  // an ordinary binding initialized with the value, and REASSIGNING it
  // leaves module.exports untouched, as in Node.
  const g = lowerer.globalsByDeclNode.get(whole.assign);
  if (g === undefined) return null;
  return { kind: "varRef", localId: g.id, type: g.type, loc: locOf(blame) };
}

/** True when wholeExportValue would answer a value for `dep` — the
 * side-effect-free shape test used where lowering the value would be
 * premature (binding classification, property-symbol resolution). */
export function hasWholeExportValue(lowerer: Lowerer, dep: ts.SourceFile, depth = 0): boolean {
  if (lowerer.cjsRuntimeWholeExportValueSlotOf(dep) !== null) return true;
  const whole = cjsWholeExportValueOf(dep);
  if (whole === null || depth > 32) return false;
  const inner = inlineProgramRequireOf(lowerer, whole.rhs);
  if (inner !== null) return hasWholeExportValue(lowerer, inner.dep, depth + 1);
  if (ts.isIdentifier(whole.rhs) || ts.isClassExpression(whole.rhs)) return true;
  return lowerer.globalsByDeclNode.has(whole.assign);
}

/** The represented whole-export value behind a plain module binding
 * (`const m = require("./x")`, `import d from "./x.cjs"`, a
 * createRequire binding) of a single-value module: Node's require
 * answers module.exports, so the binding IS that value. Null for table
 * modules, for split bindings (`var m; m = require("./x")` — their own
 * path owns the read), and for exports with no represented value. */
export function wholeExportValueOfModuleBinding(
  lowerer: Lowerer,
  expr: ts.Identifier,
  depth = 0,
): IrExpr | null {
  if (depth > 32) return null;
  // A require binding of a run-time export choice keeps its own storage (the
  // value its require read), so a read — also from a separately declared
  // function — goes through the binding, never the dependency's live export.
  const bindingSymbol = lowerer.checker.getSymbolAtLocation(expr);
  if (bindingSymbol !== undefined && lowerer.cjsRuntimeRequireBindings.has(bindingSymbol))
    return null;
  if (splitRequireBindingOfIdent(lowerer, expr) !== null) return null;
  const dep = lowerer.cjsModuleBindingDepOf(expr);
  // An ESM default import of a module whose whole export is chosen at run
  // time was bound to the value that module held when it finished
  // evaluating. Node keeps that value even after an exported function
  // replaces module.exports, so the module's snapshot owns that read. A
  // require binding is not an import: it holds the value its own require
  // answered (created after a replacement, it sees the replacement).
  const symbol = lowerer.checker.getSymbolAtLocation(expr);
  const importBinding =
    symbol !== undefined &&
    symbol.declarations.some(
      (d) => ts.isImportClause(d) || ts.isNamespaceImport(d) || ts.isImportSpecifier(d),
    );
  const snapshot = dep !== null && importBinding ? lowerer.cjsRuntimeExportSnapshotOf(dep) : null;
  if (snapshot !== null)
    return { kind: "varRef", localId: snapshot.id, type: DYN, loc: locOf(expr) };
  if (dep === null || cjsNamespaceModule(lowerer, dep)) return null;
  if (!hasWholeExportValue(lowerer, dep)) return null;
  return wholeExportValue(lowerer, dep, expr, depth);
}

/** `require("./x")` as a value (`require("debug")("ns")`, `new
 * (require("./C"))()`, `{ verify: require("./verify") }`): the module's
 * %init at this position, then its whole-export value. Null when `call`
 * is not an inline program-module require. */
export function lowerInlineRequireValue(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const req = inlineProgramRequireOf(lowerer, call);
  if (req === null) return null;
  const value = wholeExportValue(lowerer, req.dep, call, 0);
  if (value === null) {
    // A table module's require answers its exports object in a NESTED
    // position (a function body, an IIFE included): the runtime's
    // per-module view over the export globals, one object per module, so
    // Node's cache identity holds. A top-level inline require keeps its
    // fence, as it had.
    const target = cjsNamespaceTargetOf(lowerer, req.dep);
    const exportsObject =
      nestedRequirePosition(call) || (target !== null && lowerer.cjsExportsObjects.has(target))
        ? cjsExportsObjectValue(lowerer, req.dep, call)
        : null;
    if (exportsObject !== null) return withRequireInit(lowerer, req, exportsObject);
    lowerer.unsupported(
      "SC1090",
      call,
      cjsNamespaceModule(lowerer, req.dep)
        ? `the exports object of '${req.spec}' as a value (its exports compile to a static table: read require(${JSON.stringify(req.spec)}).member directly, or bind const m = require(${JSON.stringify(req.spec)}) at the module's top level)`
        : `the whole export of '${req.spec}' as a value (its 'module.exports =' value has no static representation)`,
    );
  }
  return withRequireInit(lowerer, req, value);
}

/** Whether `call` sits inside a function body or parameter list (an IIFE
 * included): a require there evaluates when the function runs, so its value
 * is the module's exports object. */
function nestedRequirePosition(call: ts.Node): boolean {
  for (
    let parent: ts.Node | undefined = call.parent;
    parent !== undefined && !ts.isSourceFile(parent);
    parent = parent.parent
  ) {
    if (ts.isFunctionLike(parent)) return true;
  }
  return false;
}

/** A compiled CommonJS module's exports object as a checked-dynamic value:
 * the runtime's per-module view over the module's export globals, which
 * every require of that module answers (the same object an `import * as`
 * answers). Null for a module whose exports are not a static table. The
 * view is read-only and its keys are sorted, where Node's object is
 * writable in insertion order; reads answer the live exports. */
export function cjsExportsObjectValue(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  blame: ts.Node,
): IrExpr | null {
  // Node hands out the SAME exports object for a module and for every module
  // that forwards it (`module.exports = require("./base")`), so the view is
  // the terminal table's — one runtime object per module, identity included.
  const target = cjsNamespaceTargetOf(lowerer, dep);
  if (target === null) return null;
  const loc = locOf(blame);
  // A module whose whole export is chosen at run time between static tables
  // (React's index.js) hands out the chosen table's own object: Node's
  // module.exports IS that object, identity included. The selection global
  // records the 1-based index of the table the module took, so the value is
  // a choice between the tables' objects. A table without a real object
  // keeps the refusal (the read could not answer Node's object).
  {
    const conditional = cjsConditionalWholeExportTargetsOf(lowerer, target);
    const select = lowerer.cjsConditionalWholeExportSelectGlobals.get(target);
    if (conditional !== null && select !== undefined) {
      // The wrapper's own slot (assigned the chosen table's object by the
      // branch statement) answers reads and writes through its binding.
      const own = lowerer.cjsExportsObjects.get(target);
      if (own !== undefined) return varRef(own.id, DYN, loc);
      const refs = conditional.map((entry) => cjsExportsObjectRef(lowerer, entry.req.dep, loc));
      if (refs.some((ref) => ref === null)) return null;
      let chosen = refs[refs.length - 1]!;
      for (let index = refs.length - 2; index >= 0; index--)
        chosen = {
          kind: "ternary",
          cond: {
            kind: "bin",
            op: "===",
            left: varRef(select.id, F64, loc),
            right: { kind: "numLit", value: index + 1, type: F64, loc },
            type: BOOL,
            loc,
          },
          then: refs[index]!,
          else_: chosen,
          type: DYN,
          loc,
        };
      return chosen;
    }
  }
  // A module some code takes the object of has its real one: extensible,
  // in write order (cjs-exports-object-value.ts).
  const real = cjsExportsObjectRef(lowerer, target, loc);
  if (real !== null) return real;
  const type: IrType & { kind: "moduleNs" } = {
    kind: "moduleNs",
    moduleId: `file:${tsgoPath(resolve(target.fileName))}`,
  };
  return moduleNamespaceDynValue(lowerer, {
    kind: "moduleNsRef",
    moduleId: type.moduleId,
    type,
    loc,
  });
}

/** Lowers `inner` (a member read or member call whose receiver is the
 * inline require) with that require marked as handled, so the receiver
 * resolves as a module binding, then sequences the module's %init first. */
export function lowerWithInlineRequireInit(
  lowerer: Lowerer,
  req: InlineRequire,
  inner: () => IrExpr,
): IrExpr {
  lowerer.inlineRequireInitDone.add(req.call);
  try {
    return withRequireInit(lowerer, req, inner());
  } finally {
    lowerer.inlineRequireInitDone.delete(req.call);
  }
}

/** A `require()` of a relative specifier that names no module: Node's
 * catchable MODULE_NOT_FOUND, thrown where the call sits. The module graph
 * is fixed at build time, so a file that Node's CommonJS resolution does not
 * find then (the exact file, its `.js`, `.json` and `.node` spellings, a
 * directory's `main` or index) can never load, and the compiled call is
 * Node's throw, as it already is for a package nothing installed resolves.
 * Null when the program resolves the specifier or Node would find a file:
 * those keep their own lowering or refusal. `node` is the call or the
 * statement that holds it. */
export function unresolvedRequireThrow(
  lowerer: Lowerer,
  node: ts.Node,
  spec: string,
  type: IrType,
): IrExpr | null {
  if (!isRelativeSpecifier(spec)) return null;
  const sf = ts.getSourceFileOfNode(node);
  if (!isCjsJsFile(sf, lowerer.program)) return null;
  if (
    lowerer.facts.importedModule(sf, spec, "require") ??
    lowerer.facts.npmStaticModule(sf, spec, "require")
  )
    return null;
  const resolved = resolveCjsRuntime(sf.fileName, spec);
  if (resolved.ok || resolved.error.code !== "MODULE_NOT_FOUND") return null;
  return nodeThrowExpr(0, "MODULE_NOT_FOUND", resolved.error.message, type, locOf(node));
}

/** A `require(...)` call of the CommonJS global in a CommonJS file that no
 * other lowering claimed (not a builtin, JSON document, program module or
 * createRequire binding): a package nothing installed resolves, or a
 * relative path that names no file, throws Node's catchable
 * MODULE_NOT_FOUND at the call, and every other form is refused by name
 * instead of as an unlowerable `require` value. */
export function lowerUncompiledRequireCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  if (!ts.isIdentifier(call.expression) || call.expression.text !== "require") return null;
  const sf = ts.getSourceFileOfNode(call);
  if (!isCjsJsFile(sf, lowerer.program) || !isCjsRequireGlobal(lowerer, call.expression))
    return null;
  if (createRequireCalleeFileOf(lowerer, call.expression) !== null) return null;
  const spec = requireSpecOf(call);
  if (spec === null) {
    lowerer.unsupported(
      "SC1090",
      call,
      'require() with a computed specifier (the compiled module graph is fixed at build time: require("<string literal>") lowers)',
      undefined,
      "dynamic-require",
    );
  }
  if (canonicalBuiltinModule(spec) !== null) return null;
  // A package that runs in a Node island loads at the call (scope B).
  const island = lowerIslandRequireCall(lowerer, call);
  if (island !== null) return island;
  if (!spec.startsWith(".") && !spec.startsWith("/") && !spec.startsWith("#")) {
    const refusal = probeNodeRequireRefusal(sf.fileName, spec);
    if (refusal !== null) {
      return nodeThrowExpr(0, "MODULE_NOT_FOUND", refusal.message, DYN, locOf(call));
    }
    lowerer.unsupported(
      "SC1090",
      call,
      `require() of the package '${spec}' in an expression (the package is not compiled into this program)`,
    );
  }
  const missing = unresolvedRequireThrow(lowerer, call, spec, DYN);
  if (missing !== null) return missing;
  lowerer.unsupported(
    "SC1090",
    call,
    `require() of '${spec}' in an expression (it does not resolve to a compiled program module)`,
  );
}

/** The elements of a top-level `const { key: { ... } } = require("./x")`
 * declaration over a program module whose nested pattern destructures the
 * named export's value (preflight admits exactly these). Plain elements
 * stay alias plumbing. */
export function requireNestedPatternsOf(decl: ts.VariableDeclaration): ts.BindingElement[] {
  if (!ts.isObjectBindingPattern(decl.name) || decl.initializer === undefined) return [];
  const spec = requireSpecOf(decl.initializer);
  if (spec === null || canonicalBuiltinModule(spec) !== null) return [];
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return [];
  return decl.name.elements.nodes.filter(
    (e) =>
      e.name !== undefined &&
      ts.isObjectBindingPattern(e.name) &&
      e.propertyName !== undefined &&
      ts.isIdentifier(e.propertyName) &&
      e.initializer === undefined &&
      e.dotDotDotToken === undefined,
  );
}

/** The rest elements of a top-level `const { a, ...rest } = require("./x")`
 * declaration over a program-module table (preflight admits exactly these):
 * Node copies the module's remaining own enumerable exports into a fresh
 * object at the require, which lower-stmts.ts materializes from the table's
 * statically known members. */
export function requireRestElementsOf(decl: ts.VariableDeclaration): ts.BindingElement[] {
  if (!ts.isObjectBindingPattern(decl.name) || decl.initializer === undefined) return [];
  const spec = requireSpecOf(decl.initializer);
  if (spec === null || canonicalBuiltinModule(spec) !== null) return [];
  if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return [];
  return decl.name.elements.nodes.filter(
    (e): e is ts.BindingElement =>
      e.name !== undefined && ts.isIdentifier(e.name) && e.dotDotDotToken !== undefined,
  );
}

/** The runtime own enumerable export names of a CommonJS table module, in
 * Node's insertion order — the object's own key order, which is what
 * `{ a, ...rest } = require("./m")` copies. Follows `module.exports =
 * require("./y")` re-exports. Null when the exports object's keys are not
 * statically known (computed keys, spreads, non-literal table values). */
export function cjsTableExportNamesInOrder(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  depth = 0,
): string[] | null {
  return cjsTableExportNamesOf(
    dep,
    depth,
    (expr) => inlineProgramRequireOf(lowerer, expr)?.dep ?? null,
  );
}

/** The lowerer-free core of cjsTableExportNamesInOrder: `reExportDepOf`
 * names the program module a `module.exports = require("<spec>")` value
 * re-exports, or null when that value is not such a re-export. */
export function cjsTableExportNamesOf(
  dep: ts.SourceFile,
  depth: number,
  reExportDepOf: (expr: ts.Expression) => ts.SourceFile | null,
): string[] | null {
  if (depth > 32) return null;
  const stmts = dep.statements.nodes;
  let lastTable = -1;
  for (let i = 0; i < stmts.length; i++) {
    const cjs = cjsExportAssignmentOf(stmts[i]!);
    if (cjs?.kind === "table" && cjsExportDiscardReason(stmts[i]!) === null) lastTable = i;
  }
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };
  if (lastTable >= 0) {
    const table = cjsExportAssignmentOf(stmts[lastTable]!);
    if (table?.kind !== "table") return null;
    let rhs = table.expr.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    const inner = reExportDepOf(rhs);
    if (inner !== null) {
      // A re-export: the export object IS the inner module's, so its own
      // keys come first, and this module's member writes after the
      // assignment append to that same object. A `module.exports.f =`
      // write lands on the assigned object; an `exports.f =` write only
      // when the assignment rebinds `exports`, which the discard test
      // below enforces (Node drops the others).
      const innerNames = cjsTableExportNamesOf(inner, depth + 1, reExportDepOf);
      if (innerNames === null) return null;
      for (const name of innerNames) add(name);
    } else {
      const lit = table.obj ?? cjsExportTargetLiteral(rhs, dep);
      if (lit === null) {
        // esbuild's getter table (`var T = {}; __export(T, {...});
        // module.exports = T`): the getters are the exports object's own
        // enumerable keys, in table order.
        const getter = cjsGetterTableOf(dep);
        if (getter === null || getter.install !== table.expr) return null;
        for (const name of getter.entries.keys()) add(name);
      } else {
        for (const prop of lit.properties.nodes) {
          if (ts.isSpreadAssignment(prop)) return null;
          const nameNode = prop.name;
          if (nameNode === undefined || ts.isComputedPropertyName(nameNode)) return null;
          if (!(ts.isIdentifier(nameNode) || ts.isStringLiteralLike(nameNode))) return null;
          // `__proto__: value` sets the prototype; it is not an own key.
          if (nameNode.text === "__proto__" && !ts.isShorthandPropertyAssignment(prop)) continue;
          add(nameNode.text);
        }
      }
    }
    for (let i = lastTable + 1; i < stmts.length; i++) {
      const member = cjsExportAssignmentOf(stmts[i]!);
      if (member?.kind !== "member" || cjsExportDiscardReason(stmts[i]!) !== null) continue;
      if (!ts.isIdentifier(member.name)) return null;
      add(member.name.text);
    }
    return names;
  }
  // Member exports only (`exports.a = …`): the original exports object's
  // own keys, in assignment order.
  for (const stmt of stmts) {
    const member = cjsExportAssignmentOf(stmt);
    if (member === null || cjsExportDiscardReason(stmt) !== null) continue;
    if (member.kind !== "member" || !ts.isIdentifier(member.name)) return null;
    add(member.name.text);
  }
  return names;
}

/** A plain method entry of a `module.exports = { ... }` table: identifier
 * name, a body, not a generator. Its value is the method's function. */
export function cjsTableMethodEntry(
  prop: ts.ObjectLiteralElementLike,
): (ts.MethodDeclaration & { name: ts.Identifier; body: ts.Block }) | null {
  if (!ts.isMethodDeclaration(prop) || !ts.isIdentifier(prop.name) || prop.body === undefined)
    return null;
  if (prop.asteriskToken !== undefined) return null;
  return prop as ts.MethodDeclaration & { name: ts.Identifier; body: ts.Block };
}

/** `exports.<name> = value` / `module.exports.<name> = value` assignments in
 * VALUE position inside a top-level statement (`const src = exports.src =
 * []`), outside function bodies and outside the statement's own export
 * chain (`statementExport`, which the statement-level machinery owns). */
export function nestedCjsExportAssignmentsOf(
  stmt: ts.Statement,
  statementExport: ts.BinaryExpression | undefined,
): { name: ts.Identifier; value: ts.Expression }[] {
  if (!ts.isVariableStatement(stmt) && !ts.isExpressionStatement(stmt)) return [];
  const owned = new Set<ts.Node>();
  for (let e: ts.Expression | undefined = statementExport; e !== undefined;) {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) break;
    owned.add(e);
    e = e.right;
  }
  const out: { name: ts.Identifier; value: ts.Expression }[] = [];
  ts.walkPreorder(stmt, (node) => {
    if (
      node !== stmt &&
      (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))
    )
      return "skip";
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      !owned.has(node) &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.questionDotToken === undefined &&
      ts.isIdentifier(node.left.name) &&
      ((ts.isIdentifier(node.left.expression) && node.left.expression.text === "exports") ||
        isModuleExportsAccess(node.left.expression))
    ) {
      out.push({ name: node.left.name, value: node.right });
    }
    return undefined;
  });
  return out;
}

function cjsNamedBindingOf(
  lowerer: Lowerer,
  element: ts.BindingElement,
): { name: ts.Identifier; key: string } | null {
  if (
    element.initializer !== undefined ||
    element.dotDotDotToken !== undefined ||
    element.name === undefined ||
    !ts.isIdentifier(element.name)
  )
    return null;
  const property = element.propertyName ?? element.name;
  const key = ts.isComputedPropertyName(property)
    ? lowerer.foldedStringKeyOf(property.expression)
    : ts.isIdentifier(property) || ts.isStringLiteral(property)
      ? property.text
      : ts.isNumericLiteral(property)
        ? String(Number(property.text))
        : null;
  return key === null ? null : { name: element.name, key };
}

/** `const { A, B: b } = ns` at a module's top level, where `ns` is a
 * CommonJS module binding over a table module (picomatch's `const {
 * MAX_LENGTH, ... } = constants`): each name takes a snapshot of the named
 * export's value at this statement, exactly like destructuring the exports
 * object would. Null for every other declaration; the plain elements and
 * their key names otherwise. */
export function cjsNamespaceDestructureOf(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): { dep: ts.SourceFile; elements: { name: ts.Identifier; key: string }[] } | null {
  if (!ts.isObjectBindingPattern(decl.name) || decl.initializer === undefined) return null;
  const stmt = decl.parent?.parent;
  if (stmt === undefined || !ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent))
    return null;
  if (!isJsSourceFile(stmt.parent)) return null;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  if (!ts.isIdentifier(init) || !lowerer.cjsLocalModuleBindingOf(init)) return null;
  const dep = lowerer.cjsModuleBindingDepOf(init);
  if (dep === null) return null;
  const elements: { name: ts.Identifier; key: string }[] = [];
  for (const e of decl.name.elements.nodes) {
    const binding = cjsNamedBindingOf(lowerer, e);
    if (binding === null) return null;
    elements.push(binding);
  }
  return { dep, elements };
}

type MemberWrite = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function memberWritesByName(lowerer: Lowerer): Map<string, MemberWrite[]> {
  if (lowerer.cjsMemberWritesByName !== null) return lowerer.cjsMemberWritesByName;
  const writes = new Map<string, MemberWrite[]>();
  const visit = (node: ts.Node): void => {
    const key = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : null;
    if (key !== null && isWriteTarget(node as MemberWrite)) {
      const sites = writes.get(key);
      if (sites === undefined) writes.set(key, [node as MemberWrite]);
      else sites.push(node as MemberWrite);
    }
    ts.forEachChild(node, visit);
  };
  for (const sf of lowerer.fileTag.keys()) if (!sf.isDeclarationFile) visit(sf);
  lowerer.cjsMemberWritesByName = writes;
  return writes;
}

/** Whether a write can run after its module's initialization returned:
 * from another module, a callable body, or an instance field initializer. */
function writeRunsAfterInit(write: ts.Node, exporter: ts.SourceFile): boolean {
  if (ts.getSourceFileOfNode(write) !== exporter) return true;
  for (let parent = write.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
    if (ts.isFunctionLike(parent)) return true;
    if (
      ts.isPropertyDeclaration(parent) &&
      !ts.getModifiers(parent)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
    )
      return true;
  }
  return false;
}

/** Whether a CommonJS data export can change after its module initialized,
 * so bindings that copy it must not alias its storage. */
export function cjsExportChangesAfterInit(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  const cached = lowerer.cjsLateWrittenExports.get(symbol);
  if (cached !== undefined) return cached;
  const exporter = symbol.declarations[0] && ts.getSourceFileOfNode(symbol.declarations[0]);
  const changes =
    exporter !== undefined &&
    (memberWritesByName(lowerer).get(ts.symbolName(symbol)) ?? []).some(
      (write) => writeRunsAfterInit(write, exporter) && writesExport(lowerer, write, symbol),
    );
  lowerer.cjsLateWrittenExports.set(symbol, changes);
  return changes;
}

function writesExport(lowerer: Lowerer, write: MemberWrite, symbol: ts.Symbol): boolean {
  let target = lowerer.checker.getSymbolAtLocation(
    ts.isPropertyAccessExpression(write) ? write.name : write.argumentExpression,
  );
  if (
    target === undefined &&
    (isCjsModuleExports(lowerer, write.expression) ||
      isCjsExportsIdentifier(lowerer, write.expression))
  )
    target = lowerer.cjsModuleExportSymbol(ts.getSourceFileOfNode(write), ts.symbolName(symbol));
  if (target !== undefined && target.flags & ts.SymbolFlags.Alias)
    target = lowerer.checker.getAliasedSymbol(target);
  return target === symbol;
}

/** Require destructuring needs storage for getters and data exports that
 * may change after the module initializes. Stable exports remain aliases. */
export function cjsRequireSnapshotBindingsOf(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): {
  dep: ts.SourceFile;
  bindings: Map<ts.BindingElement, { name: ts.Identifier; key: string }>;
} | null {
  if (!ts.isObjectBindingPattern(decl.name) || decl.initializer === undefined) return null;
  const dep = lowerer.cjsModuleRefDepOf(decl.initializer);
  if (dep === null) return null;
  const bindings = new Map<ts.BindingElement, { name: ts.Identifier; key: string }>();
  // A partial require() cycle: every plain binding snapshots the live
  // exports object's member at this statement — the value Node
  // destructures, undefined included.
  const partial = lowerer.program.analysis.partialCjsCycleMembers.has(dep);
  // esbuild's getter table: every entry is a getter Node runs once at the
  // destructuring read, so the binding snapshots the value here even when
  // the getter returns a plain module-level binding nothing ever writes at
  // the export property (a later reassignment of that binding must not
  // reach the destructured copy).
  const getterTable = lowerer.getterTableOf(dep) !== null;
  for (const element of decl.name.elements.nodes) {
    const binding = cjsNamedBindingOf(lowerer, element);
    if (binding === null) continue;
    if (partial || getterTable) {
      bindings.set(element, binding);
      continue;
    }
    let symbol = lowerer.cjsModuleExportSymbol(dep, binding.key);
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
      symbol = lowerer.checker.getAliasedSymbol(symbol);
    if (
      symbol !== undefined &&
      (symbol.declarations.some(ts.isGetAccessorDeclaration) ||
        cjsExportChangesAfterInit(lowerer, symbol))
    )
      bindings.set(element, binding);
  }
  return bindings.size === 0 ? null : { dep, bindings };
}

/** Whether export global `g` belongs to a module other than `dep` — a
 * member slot some other file registered for the checker's synthesized
 * member symbol both files share. */
function foreignExportGlobal(lowerer: Lowerer, dep: ts.SourceFile, g: IrGlobal): boolean {
  const raw = lowerer.fileTag.get(dep) ?? "";
  const ownPrefix = `%g.${raw === "" ? "e." : raw.replace(/^%/, "")}%`;
  return g.id.startsWith("%g.") && g.id.includes("%export.") && !g.id.startsWith(ownPrefix);
}

/** The value of `dep`'s export `key` read from another module: its export
 * global, or the function/class declaration it aliases. Null when it has no
 * static value. */
export function cjsExportValueByName(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  key: string,
  blame: ts.Node,
): IrExpr | null {
  // The member's storage registered where the module writes it, by name:
  // exactly what the module's export write left, including members the
  // checker gives no readable declaration (react.development.js attaches
  // `exports.x` inside its IIFE, where the value is a local of that
  // function's evaluation, not a global the importing module can read).
  const byName = lowerer.cjsInFileExportMemberGlobals.get(dep)?.get(key) ?? null;
  const slot = (): IrExpr | null =>
    byName === null
      ? null
      : { kind: "varRef", localId: byName.id, type: byName.type, loc: locOf(blame) };
  let sym = lowerer.cjsModuleExportSymbol(dep, key);
  if (sym !== undefined && sym.flags & ts.SymbolFlags.Alias)
    sym = lowerer.checker.getAliasedSymbol(sym);
  let direct = sym === undefined ? undefined : lowerer.globalsBySymbol.get(sym);
  // A module whose whole export is chosen at run time between statically
  // known tables (react/index.js's conditional `module.exports = require(…)`)
  // registers one slot per member and claims the checker's synthesized
  // member symbol, which every table it can select shares. When `dep` is one
  // of those tables, its own value is what its export statement wrote; the
  // wrapper's slot is only a copy of it, filled AT the wrapper's conditional
  // statement. Reading the wrapper's slot here made that copy statement read
  // itself — the slot stayed unset, and its readers trapped on null — so a
  // global another module owns falls through to this module's declarations.
  if (direct !== undefined && foreignExportGlobal(lowerer, dep, direct)) direct = undefined;
  if (direct) return { kind: "varRef", localId: direct.id, type: direct.type, loc: locOf(blame) };
  for (const d of sym?.declarations ?? []) {
    const byDecl = lowerer.globalsByDeclNode.get(d);
    if (byDecl !== undefined && !foreignExportGlobal(lowerer, dep, byDecl))
      return { kind: "varRef", localId: byDecl.id, type: byDecl.type, loc: locOf(blame) };
    // A getter is a function Node runs on every read, so it keeps its call.
    if (ts.isGetAccessorDeclaration(d)) return cjsAccessorCall(lowerer, d, locOf(blame));
  }
  const stored = slot();
  if (stored !== null) return stored;
  for (const d of sym?.declarations ?? []) {
    // Alias plumbing: a shorthand/identifier table entry or a member
    // export naming a declaration. Reading that identifier IS the value —
    // when it names a module-level binding. One nested in a function is
    // that function's local, and the export write's slot answered above.
    if (ts.isShorthandPropertyAssignment(d)) return lowerer.lowerShorthandValue(d);
    if (ts.isPropertyAssignment(d) && ts.isIdentifier(d.initializer)) {
      if (declarationIsModuleLevel(lowerer, d.initializer)) return lowerer.lowerExpr(d.initializer);
      continue;
    }
    if ((ts.isFunctionDeclaration(d) || ts.isClassDeclaration(d)) && d.name !== undefined)
      if (declarationIsModuleLevel(lowerer, d)) return lowerer.lowerExpr(d.name);
  }
  // esbuild's getter table: a getter body that is not one module-level
  // identifier (`metaTag: () => pkgmeta.tag`) has no export symbol of its
  // own. Node runs the getter on every read, so the value is the returned
  // expression evaluated here, at the read site.
  const getterValue = lowerer.getterTableOf(dep)?.entries.get(key);
  if (getterValue !== undefined) return lowerer.lowerExpr(getterValue);
  return null;
}

/** The export symbol a member of a CommonJS require binding names when the
 * checker's module shape omits it: esbuild's getter table defines its
 * exports with `__export(T, { name: () => value })`, so the checker sees
 * only `module.exports = T` (an empty object) and resolves no member.
 * The getter's returned identifier is the module-level binding Node's
 * getter reads — the symbol a plain `exports.name = name` export resolves
 * to, which every member path (heritage, calls, reads) already handles.
 * Null for other members and for getter values that are not a single
 * identifier (those lower through cjsExportValueByName). */
export function cjsTableMemberSymbolOf(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): ts.Symbol | null {
  if (access.questionDotToken !== undefined || !ts.isIdentifier(access.name)) return null;
  const recv = access.expression;
  if (!lowerer.cjsLocalModuleBindingOf(recv)) return null;
  const dep = ts.isIdentifier(recv)
    ? lowerer.cjsModuleBindingDepOf(recv)
    : lowerer.cjsModuleRefDepOf(recv);
  if (dep === null) return null;
  const value = lowerer.getterTableOf(dep)?.entries.get(access.name.text);
  if (value === undefined || !ts.isIdentifier(value)) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(value);
  if (symbol === undefined) return null;
  return symbol.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
}

/** The own property names of Object.prototype: a plain CommonJS exports
 * object answers reads of these through its prototype chain, so they are
 * not absent from it even though no export statement names them. */
const OBJECT_PROTOTYPE_MEMBERS: ReadonlySet<string> = new Set([
  "constructor",
  "__defineGetter__",
  "__defineSetter__",
  "hasOwnProperty",
  "__lookupGetter__",
  "__lookupSetter__",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
  "__proto__",
]);

/** True when `name` belongs to Object.prototype, which every plain exports
 * object inherits. */
export function isObjectPrototypeMember(name: string): boolean {
  return OBJECT_PROTOTYPE_MEMBERS.has(name);
}

/** True when the module's kept `module.exports =` statement installs a
 * Proxy over a table: its trap may answer (or throw for) any member, so a
 * name the table lacks is not statically absent. */
function cjsExportsObjectIsProxy(sf: ts.SourceFile): boolean {
  for (const stmt of sf.statements.nodes) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (cjs?.kind !== "table" || cjsExportDiscardReason(stmt) !== null) continue;
    let rhs: ts.Expression = cjs.expr.right;
    while (ts.isParenthesizedExpression(rhs)) rhs = rhs.expression;
    if (
      ts.isNewExpression(rhs) &&
      ts.isIdentifier(rhs.expression) &&
      rhs.expression.text === "Proxy"
    )
      return true;
  }
  return false;
}

/** True when `dep`'s compiled exports object can carry no `name` member:
 * nothing in the module's export table — the checker's inferred exports,
 * the export globals the lowering registered, or the names Node's lexer
 * detects — names it, so a requirer reads Node's undefined. */
export function cjsModuleLacksExport(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  name: string,
  /** The member name node, when the caller has one. A symbol the checker
   * resolves to a declaration this program compiles (a respelled bundle
   * chunk's table entry) names a member the program defines, whatever the
   * module's inferred export map says. */
  memberNode?: ts.Node,
): boolean {
  // Object.prototype's own names reach every plain exports object through
  // its prototype chain: a read of one is the inherited value.
  if (isObjectPrototypeMember(name)) return false;
  if (memberNode !== undefined) {
    let sym = lowerer.checker.getSymbolAtLocation(memberNode);
    if (sym !== undefined && sym.flags & ts.SymbolFlags.Alias)
      sym = lowerer.checker.getAliasedSymbol(sym);
    if (sym !== undefined) {
      // A declaration this program compiles (a respelled bundle chunk's
      // table entry) names a member the program defines.
      if (sym.declarations.some((d) => !ts.getSourceFileOfNode(d).isDeclarationFile)) return false;
      // A standard-library or @types surface answers the read itself (a
      // bundle's member spread from `fs`): those lowerings stay.
      if (lowerer.isStdlibSymbol(sym)) return false;
    }
  }
  const target = cjsNamespaceTargetOf(lowerer, dep) ?? dep;
  // A Proxy's trap decides its absent members, and the compiled program
  // cannot run traps: those reads keep their existing refusal.
  if (cjsExportsObjectIsProxy(target)) return false;
  if (lowerer.cjsModuleExportSymbol(target, name) !== undefined) return false;
  if (lowerer.cjsInFileExportMemberGlobals.get(target)?.has(name) === true) return false;
  // esbuild's getter table defines its entries as enumerable getters on the
  // exports object, so `require()` answers them like plain member exports;
  // Node's lexer does not see them (the ESM facade needs esbuild's dead
  // `0 && (module.exports = {...})` annotation), but a require read does.
  if (lowerer.getterTableOf(target)?.entries.has(name) === true) return false;
  return !lowerer.cjsNamespaceOf(target).names.has(name);
}

/** The value a CommonJS exports object answers for a member it carries no
 * export for: undefined. `node` is the read site; its checker type — the
 * declaration the read was written against — keeps its arms and gains the
 * undefined arm the runtime can hold (a value the static table may not
 * have, an export a module's path never assigned). */
export function cjsAbsentMemberValue(
  lowerer: Lowerer,
  node: ts.Expression,
  /** The member name node, when the read names one. A checker with no
   * symbol there typed the read from a module shape it inferred — a
   * JavaScript source's error-any — rather than from a declaration the
   * program was written against. */
  memberNode?: ts.Node,
): IrExpr {
  const loc = locOf(node);
  if (memberNode !== undefined && lowerer.checker.getSymbolAtLocation(memberNode) === undefined)
    return dynUndefinedExpr(loc);
  const declared = lowerer.mapTypeOf(lowerer.typeOf(node));
  const plain: IrExpr = { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  if (declared === null) return plain;
  if (declared.kind === "dyn") return dynUndefinedExpr(loc);
  if (
    declared.kind === "void" ||
    isUnitType(declared) ||
    lowerer.typeNamesUnregisteredClass(declared)
  )
    return plain;
  const type = lowerer.runtimeOptionalType(declared);
  if (type.kind === "dyn") return dynUndefinedExpr(loc);
  return lowerer.wrappedUndefined(type, loc) ?? plain;
}

/** Whether `dep`'s export `name` is a runtime-optional slot: its module may
 * finish its evaluation without assigning it. */
export function cjsExportIsRuntimeOptional(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  name: string,
): boolean {
  const target = cjsNamespaceTargetOf(lowerer, dep) ?? dep;
  const symbol = lowerer.cjsModuleExportSymbol(target, name);
  const g =
    lowerer.cjsInFileExportMemberGlobals.get(target)?.get(name) ??
    (symbol === undefined ? undefined : lowerer.globalsBySymbol.get(symbol));
  return g !== undefined && lowerer.isRuntimeOptionalGlobal(g);
}

/** The storage of a CommonJS module member whose value is a checked-dynamic
 * object (a JS object other modules may write), read through a require or
 * default-import binding (`m.name`, `require("./m").name`). A binding that
 * copies that read must hold the same dynamic value, or its writes would
 * be checked against the checker's static shape. Null for every other
 * member read. */
export function cjsDynamicExportStorage(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  /** A type-only question (does this read reach a checked-dynamic export
   * slot?): answer the storage without the module-init lowering a read at
   * this position would need. Collection asks before any module's %init is
   * named, so a require at file scope must not lower its initializer there. */
  probe = false,
): IrExpr | null {
  if (lowerer.cjsInFileExportMemberGlobals.size === 0) return null;
  const recv = access.expression;
  let dep: ts.SourceFile | null = null;
  if (ts.isCallExpression(recv)) {
    const req = inlineProgramRequireOf(lowerer, recv);
    dep = req === null ? null : req.dep;
  } else if (ts.isIdentifier(recv)) {
    dep = lowerer.cjsModuleBindingDepOf(recv);
  } else if (ts.isPropertyAccessExpression(recv)) {
    dep = lowerer.cjsModuleRefDepOf(recv);
  }
  if (dep === null) return null;
  const target = cjsNamespaceTargetOf(lowerer, dep) ?? dep;
  const symbol = lowerer.cjsModuleExportSymbol(target, access.name.text);
  const g =
    lowerer.cjsInFileExportMemberGlobals.get(target)?.get(access.name.text) ??
    (symbol === undefined ? undefined : lowerer.globalsBySymbol.get(symbol));
  if (g === undefined || g.type.kind !== "dyn") return null;
  const storage: IrExpr = { kind: "varRef", localId: g.id, type: g.type, loc: locOf(access) };
  if (!probe && ts.isCallExpression(access.expression)) {
    const req = inlineProgramRequireOf(lowerer, access.expression);
    if (req !== null && !lowerer.inlineRequireInitDone.has(req.call))
      return withRequireInit(lowerer, req, storage);
  }
  return storage;
}

/** The storage of a CommonJS module member the module may leave unassigned
 * (a runtime-optional export global), read through a require or
 * default-import binding (`m.name`, `require("./m").name`). Null for every
 * other member read. */
export function cjsRuntimeOptionalExportStorage(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  // No compiled CommonJS export table in the program: nothing to look up.
  if (lowerer.cjsInFileExportMemberGlobals.size === 0) return null;
  const recv = access.expression;
  if (ts.isCallExpression(recv)) {
    // `require("./m").name`: the require runs at this read's position, so
    // the module's %init — its side effects, and the entry value every slot
    // starts from — runs before the storage is read.
    const req = inlineProgramRequireOf(lowerer, recv);
    if (req === null) return null;
    const storage = cjsRuntimeOptionalExportStorageOf(lowerer, req.dep, access);
    return storage === null || lowerer.inlineRequireInitDone.has(req.call)
      ? storage
      : withRequireInit(lowerer, req, storage);
  }
  const dep = ts.isIdentifier(recv)
    ? lowerer.cjsModuleBindingDepOf(recv)
    : ts.isPropertyAccessExpression(recv)
      ? lowerer.cjsModuleRefDepOf(recv)
      : null;
  return dep === null ? null : cjsRuntimeOptionalExportStorageOf(lowerer, dep, access);
}

/** The runtime-optional slot behind `access`, read from module `dep`. */
function cjsRuntimeOptionalExportStorageOf(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const target = cjsNamespaceTargetOf(lowerer, dep) ?? dep;
  const name = access.name.text;
  const symbol = lowerer.cjsModuleExportSymbol(target, name);
  const g =
    lowerer.cjsInFileExportMemberGlobals.get(target)?.get(name) ??
    (symbol === undefined ? undefined : lowerer.globalsBySymbol.get(symbol));
  return g !== undefined && lowerer.isRuntimeOptionalGlobal(g)
    ? { kind: "varRef", localId: g.id, type: g.type, loc: locOf(access) }
    : null;
}

/** The CommonJS module and export name a binding identifier reads, when it
 * is bound by a destructured require of a program module's export table
 * (`const { name } = require("./m")`, `const { name } = m`). Null for
 * every other binding. */
export function cjsDestructuredModuleBindingOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): { dep: ts.SourceFile; key: string } | null {
  const symbol = lowerer.checker.getSymbolAtLocation(ident);
  const element = symbol?.declarations.find(ts.isBindingElement);
  if (element === undefined || element.dotDotDotToken !== undefined) return null;
  if (!ts.isIdentifier(element.name) || element.name.text !== ident.text) return null;
  const pattern = element.parent;
  const decl = pattern?.parent;
  if (
    pattern === undefined ||
    !ts.isObjectBindingPattern(pattern) ||
    decl === undefined ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined
  )
    return null;
  const stmt = decl.parent?.parent;
  if (stmt === undefined || !ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent))
    return null;
  const property = element.propertyName ?? element.name;
  if (!ts.isIdentifier(property) && !ts.isStringLiteralLike(property)) return null;
  let init: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(init)) init = init.expression;
  const dep =
    ts.isIdentifier(init) && lowerer.cjsLocalModuleBindingOf(init)
      ? lowerer.cjsModuleBindingDepOf(init)
      : lowerer.cjsModuleRefDepOf(decl.initializer);
  if (dep === null || !cjsNamespaceModule(lowerer, dep)) return null;
  return { dep, key: property.text };
}

/** Whether a declaration is a module-level binding of its file: nothing
 * between it and the source file opens a function frame. A declaration
 * inside a function belongs to that call's frame, so another module's
 * evaluation cannot read it. A flattened namespace block hoists its
 * declarations to module level. */
function declarationIsModuleLevel(lowerer: Lowerer, node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent) {
    if (ts.isSourceFile(p)) return true;
    if (ts.isFunctionLike(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) return false;
    if (lowerer.nsBlocks.get(p) === "flattened") return true;
  }
  return false;
}
