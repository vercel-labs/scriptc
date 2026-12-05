/* Namespace lowering (`namespace N { ... }` / legacy `module N { ... }`).
 *
 * A namespace is a STATIC shape: its members are compile-time-known
 * declarations, so the lowering flattens each instantiated namespace body
 * into the enclosing file's parts — functions and classes hoist into the
 * ordinary collection lists under NAMESPACE-QUALIFIED names, and every
 * other statement (member variables, side-effecting statements, nested
 * blocks' statements) stays in the file's init body AT ITS SOURCE
 * POSITION, so declaration-time side effects run exactly when Node runs
 * them. Qualified references (`N.x`, `A.B.f()`, `new N.C()`) resolve
 * through the checker's member symbols to the same registries bare
 * identifiers use; the namespace OBJECT itself has no runtime value and
 * every first-class use of it fences by name.
 *
 * Zero-runtime namespaces stay zero-runtime: ambient declarations
 * (`declare namespace`/`declare module`, `declare global`, string-named
 * modules) and non-instantiated bodies (only interfaces/type aliases/
 * import= aliases inside) lower to NOTHING — reads of ambient namespace
 * members compile to Node's exact catchable ReferenceError at the access
 * (the namespace object never exists at runtime, same stance as ambient
 * `declare const` reads).
 *
 * Honesty guards (Node evaluates namespace bodies in source order, and a
 * namespace member does not exist before its declaration statement ran):
 * - a qualified reference in INIT-EXECUTING position (top level, not
 *   inside a function body) textually above the member's declaration
 *   fences — Node would observe an uninitialized binding where the static
 *   resolution would read the final one;
 * - `import x = N.y` aliases are pure plumbing for IMMUTABLE targets
 *   (namespaces, functions, classes, consts); a mutable (`let`) target
 *   would need snapshot-at-alias semantics and fences;
 * - alias segments in init-position reference chains carry the same
 *   source-order guards (the alias captures its target at the alias
 *   statement).
 * References from FUNCTION BODIES take the module-globals stance the rest
 * of the compiler already takes (a body running before the declaring
 * statement is not modeled — same as top-level const reads through early
 * calls). */
import { positionTag, type PositionTagOwner } from "./structural-positions.js";
import * as ts from "../ts7/adapter.js";
import { isPackageShimFile, isShimIntrinsicName, packageShimFor } from "../package-shims.js";
import type { Lowerer } from "./lowerer.js";
import { boundIdentifiersOf } from "./lowerer.js";
import { NODE_GLOBALS_WITHOUT_NATIVE } from "./host-globals.js";
import { globalObjectInherits } from "./global-object-names.js";
import { isIslandImportBinding } from "./lower-node-island.js";
import { isNodeTypesPath } from "../dts-paths.js";
import { funduleFunctionOf, funduleMemberOf, lowerFunduleMemberValue } from "./lower-fundule.js";
import type { FileParts } from "./lower-modules.js";
import { isCjsJsFile, locOf } from "../program.js";
import { F64, type IrExpr, type IrGlobal, type IrStmt, type IrType, STRING } from "../../ir/ir.js";
import { COMMONJS_MODULE_BINDINGS } from "../builtin-modules.js";
import { nodeGlobalKind } from "./node-values.js";
import { stdlibGlobalNameOf } from "./surfaces.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";

/** True when this module declaration produces NO runtime construct at all:
 * ambient (`declare namespace/module`, `declare global`, string-named
 * modules — .d.ts surface or user-file declares) or a non-instantiated
 * body (only type-world statements inside). */
function nsZeroRuntime(decl: ts.ModuleDeclaration): boolean {
  if (isAmbientModuleDecl(decl)) return true;
  if (!ts.isIdentifier(decl.name)) return true; // string-named: ambient by grammar
  return nsTypeOnlyBody(decl);
}

/** Ambient module declaration: carries `declare` itself, sits in an
 * ambient ancestor, or is the `declare global` augmentation. */
function isAmbientModuleDecl(decl: ts.ModuleDeclaration): boolean {
  if (decl.flags & ts.NodeFlags.Ambient) return true;
  for (let p: ts.Node | undefined = decl; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isModuleDeclaration(p)) {
      if (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Ambient) return true;
      if (ts.isStringLiteral(p.name)) return true;
      if (ts.isIdentifier(p.name) && p.name.text === "global") return true;
    }
  }
  return false;
}

/** Non-instantiated body: only interfaces, type aliases, and recursively
 * non-instantiated namespaces. Such a namespace is pure type world — no
 * emit of Node's transform materializes it. import= aliases COUNT as
 * instantiating (tsc's isInstantiatedModule rule, and Node's transform
 * emits their `var x = ...` unconditionally). */
function nsTypeOnlyBody(decl: ts.ModuleDeclaration): boolean {
  let body = decl.body;
  while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
  if (body === undefined) return true;
  if (!ts.isModuleBlock(body)) return true;
  return body.statements.nodes.every(
    (s) =>
      ts.isInterfaceDeclaration(s) ||
      ts.isTypeAliasDeclaration(s) ||
      (ts.isModuleDeclaration(s) && nsTypeOnlyBody(s)),
  );
}

/** A namespace SYMBOL's runtime state: "instantiated" when any merged
 * declaration's block flattened (the object exists once a block ran;
 * merged ambient declarations don't subtract), "typeOnly"/"ambient" when
 * none did. Null for non-namespace symbols. */
function nsSymbolRuntimeKind(
  lowerer: Lowerer,
  sym: ts.Symbol,
): "instantiated" | "typeOnly" | "ambient" | null {
  if (!(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))) return null;
  let sawTypeOnly = false;
  let sawNamespace = false;
  for (const d of sym.declarations) {
    if (!ts.isModuleDeclaration(d)) continue;
    sawNamespace = true;
    let body = d.body;
    while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
    const kind = body !== undefined ? lowerer.nsBlocks.get(body) : undefined;
    if (kind === "flattened") return "instantiated";
    if (kind === "typeOnly") sawTypeOnly = true;
  }
  if (!sawNamespace) return null;
  return sawTypeOnly ? "typeOnly" : "ambient";
}

/** splitFiles' namespace hook: classify one top-level (or nested)
 * ModuleDeclaration and either skip it (zero runtime — its blocks register
 * as "typeOnly" so import= alias members still resolve statically) or
 * FLATTEN its body into the file's parts: functions/classes hoist into the
 * collection lists, everything else joins the init body in source order.
 * Nested namespaces recurse; dotted declarations (`namespace A.B.C`)
 * descend to the innermost block. */
export function collectNamespaceStmt(
  lowerer: Lowerer,
  decl: ts.ModuleDeclaration,
  fp: FileParts,
): void {
  if (nsZeroRuntime(decl)) {
    if (!isAmbientModuleDecl(decl)) registerTypeOnlyBlocks(lowerer, decl);
    return;
  }
  let body = decl.body;
  while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
  if (body === undefined || !ts.isModuleBlock(body)) return; // bodyless non-ambient: tsc-rejected
  lowerer.nsBlocks.set(body, "flattened");
  // `function N() {}` merged with `namespace N { ... }`: one value, and the
  // block's EXPORTED members are that function object's own properties
  // (lower-fundule.ts). Its members register in the merge registry instead
  // of as module globals — and every exported member form this lowering
  // cannot put on the object is refused by name rather than silently
  // reading a module global Node does not have.
  const mergedFn = funduleFunctionOf(lowerer, decl);
  // `namespace f.inner { … }` merged with `function f`: Node's transform
  // nests a second object, so the function's one own property is `inner`
  // and the block's exports are that object's. This lowering has no nested
  // object to put there; storing the exports on `f` itself would answer
  // `Object.keys(f)` with the inner names. The same refusal as the
  // `export namespace inner` spelling.
  if (mergedFn !== null && decl.body !== undefined && ts.isModuleDeclaration(decl.body))
    refuseFunduleMember(lowerer, mergedFn, decl.body, "nested namespace");
  for (const s of body.statements.nodes) {
    if (
      mergedFn !== null &&
      (ts.getCombinedModifierFlags(s as ts.Declaration) & ts.ModifierFlags.Export) !== 0
    ) {
      // An exported interface, type alias or type-only namespace is no
      // property of the function object: Node's transform emits nothing
      // for it, exactly as in a namespace that merges with no function.
      if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) continue;
      if (ts.isModuleDeclaration(s) && nsZeroRuntime(s)) {
        collectNamespaceStmt(lowerer, s, fp);
        continue;
      }
      collectFunduleMember(lowerer, mergedFn, s, fp);
      continue;
    }
    if (ts.isFunctionDeclaration(s)) fp.fnDecls.push(s);
    else if (ts.isClassDeclaration(s)) fp.classDecls.push(s);
    else if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) continue;
    else if (ts.isModuleDeclaration(s)) collectNamespaceStmt(lowerer, s, fp);
    // Everything else — member variables, side-effecting statements,
    // import= aliases (lowerStmt handles them), enums (their own fence) —
    // runs in the init body at its source position.
    else fp.topStmts.push(s);
  }
}

/** One EXPORTED member of a function+namespace merge: a table entry on the
 * function object (lower-fundule.ts). Only the forms whose value this
 * lowering can put there are collected — an exported const/let/var with an
 * initializer, and an exported function. */
function collectFunduleMember(
  lowerer: Lowerer,
  fn: ts.Identifier,
  stmt: ts.Statement,
  fp: FileParts,
): void {
  const register = (name: ts.Identifier): void => {
    const sym = lowerer.checker.getSymbolAtLocation(name);
    if (sym !== undefined) lowerer.funduleMembers.set(sym, { fn, key: name.text });
  };
  if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined) {
    // The property holds a function VALUE. A generic function has none
    // until a call picks its type arguments, and an overloaded one has a
    // signature per overload: neither can be stored, and calling the
    // declaration while leaving the property out would answer
    // `Object.keys` and `in` without it.
    const overloaded =
      stmt.body === undefined ||
      (lowerer.checker.getSymbolAtLocation(stmt.name)?.declarations ?? []).filter((d) =>
        ts.isFunctionDeclaration(d),
      ).length > 1;
    if (overloaded) refuseFunduleFunction(lowerer, fn, stmt.name, "overloaded");
    if ((stmt.typeParameters?.nodes.length ?? 0) > 0)
      refuseFunduleFunction(lowerer, fn, stmt.name, "generic");
    fp.fnDecls.push(stmt);
    register(stmt.name);
    const sf = ts.getSourceFileOfNode(stmt);
    const list = lowerer.funduleFnStores.get(sf);
    if (list === undefined) lowerer.funduleFnStores.set(sf, [stmt]);
    else list.push(stmt);
    return;
  }
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations.nodes) {
      if (!ts.isIdentifier(decl.name)) {
        lowerer.unsupported(
          "SC1090",
          decl.name,
          `a destructuring member of the function+namespace merge '${fn.text}'`,
          "a merged namespace's exported members are own properties of the function object; declare them one per name (export const a = …, export const b = …)",
        );
      }
      if (decl.initializer === undefined) {
        lowerer.unsupported(
          "SC1090",
          decl,
          `an exported binding without an initializer in the function+namespace merge '${fn.text}'`,
          "Node's transform emits no property for an exported binding without an initializer; give it one (export const x = …) or move the binding out of the merged namespace",
        );
      }
      register(decl.name);
    }
    fp.topStmts.push(stmt);
    return;
  }
  const kind = ts.isClassDeclaration(stmt)
    ? "class"
    : ts.isEnumDeclaration(stmt)
      ? "enum"
      : ts.isModuleDeclaration(stmt)
        ? "nested namespace"
        : ts.isImportEqualsDeclaration(stmt)
          ? "import= alias"
          : "declaration";
  refuseFunduleMember(lowerer, fn, stmt, kind);
}

/** The refusal for an exported member form the function object's table
 * cannot hold. */
function refuseFunduleMember(
  lowerer: Lowerer,
  fn: ts.Identifier,
  node: ts.Node,
  kind: string,
): never {
  lowerer.unsupported(
    "SC1090",
    node,
    `an exported ${kind} in the function+namespace merge '${fn.text}'`,
    "a merged namespace's exported members are own properties of the function object; this lowering writes exported const/let/var members with an initializer and exported functions there",
  );
}

/** The refusal for an exported function that has no single value to store
 * on the function object. */
function refuseFunduleFunction(
  lowerer: Lowerer,
  fn: ts.Identifier,
  name: ts.Identifier,
  kind: "generic" | "overloaded",
): never {
  lowerer.unsupported(
    "SC1090",
    name,
    `the exported ${kind} function '${name.text}' in the function+namespace merge '${fn.text}'`,
    `a merged namespace's exported members are own properties of the function object, and ${kind === "generic" ? "a generic" : "an overloaded"} function has no single value to store there; declare '${name.text}' outside the merged namespace`,
  );
}

function registerTypeOnlyBlocks(lowerer: Lowerer, decl: ts.ModuleDeclaration): void {
  let body = decl.body;
  while (body !== undefined && ts.isModuleDeclaration(body)) body = body.body;
  if (body === undefined || !ts.isModuleBlock(body)) return;
  lowerer.nsBlocks.set(body, "typeOnly");
  for (const s of body.statements.nodes) {
    if (ts.isModuleDeclaration(s)) registerTypeOnlyBlocks(lowerer, s);
  }
}

/** The namespace-path prefix of a declaration's emitted name ("A%B." for
 * an exported member of namespace A.B; "" at real top level). Segments
 * join with '%' — a character no user identifier can contain, so a
 * namespaced name can never collide with a plain top-level one after
 * mangling. NON-exported members (and non-exported nested namespace
 * segments) append the declaring block's source position: they are
 * block-local bindings — two blocks of the same namespace may each declare
 * one under the same spelling, and the position keeps their storage
 * distinct (resolution is by symbol; names only need uniqueness and
 * determinism). `modifierDecl` carries the declaration whose modifiers
 * decide exportedness (the first declarator of a variable statement). */
export function nsPathPrefix(
  owner: PositionTagOwner,
  node: ts.Node,
  modifierDecl?: ts.Node,
): string {
  const parent = node.parent;
  if (parent === undefined || !ts.isModuleBlock(parent)) return "";
  const flagsHost = modifierDecl ?? node;
  const exported =
    (ts.getCombinedModifierFlags(flagsHost as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
  const segs: string[] = [];
  for (let p: ts.Node | undefined = parent; p !== undefined && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isModuleDeclaration(p) && ts.isIdentifier(p.name)) {
      // A nested namespace STATEMENT without `export` is block-local;
      // dotted continuations (parent is a ModuleDeclaration) and top-level
      // declarations merge by name and take the plain segment.
      const nested = p.parent !== undefined && ts.isModuleBlock(p.parent);
      const nonExported =
        nested && (ts.getCombinedModifierFlags(p) & ts.ModifierFlags.Export) === 0;
      segs.unshift(p.name.text + (nonExported ? `%${positionTag(owner, p)}` : ""));
    }
  }
  return `${segs.join("%")}${exported ? "" : `%${positionTag(owner, parent)}`}.`;
}

/** The registered namespace-block kind a symbol's declaration sits in
 * ("flattened" — a lowered value namespace; "typeOnly" — a skipped
 * non-instantiated one, whose only value members are import= aliases), or
 * null. The walk stops at class/function boundaries: a static member of a
 * class INSIDE a namespace is the class's business, not the namespace's. */
function nsBlockKindOfSymbol(lowerer: Lowerer, sym: ts.Symbol): "flattened" | "typeOnly" | null {
  for (const d of sym.declarations) {
    // TYPE declarations don't make a member a namespace VALUE: a class
    // static `C.B` whose name also carries `namespace C { export
    // interface B }` is the static's business — value references consult
    // value declarations only. AMBIENT member declarations inside a real
    // block (`export declare const x` — nothing defines the property, so
    // Node reads undefined off the live object) stay unclaimed too: the
    // receiver-path fences own them, never a wrong static read.
    if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue;
    if (ts.getCombinedModifierFlags(d as ts.Declaration) & ts.ModifierFlags.Ambient) continue;
    let blocked = false;
    for (
      let p: ts.Node | undefined = d.parent;
      p !== undefined && !ts.isSourceFile(p);
      p = p.parent
    ) {
      const kind = lowerer.nsBlocks.get(p);
      if (kind !== undefined) {
        if (!blocked) return kind;
        break;
      }
      if (
        ts.isClassDeclaration(p) ||
        ts.isClassExpression(p) ||
        ts.isFunctionLike(p) ||
        ts.isInterfaceDeclaration(p) ||
        ts.isObjectLiteralExpression(p) ||
        ts.isEnumDeclaration(p)
      ) {
        blocked = true; // the member belongs to that construct, not the namespace
      }
    }
  }
  return null;
}

/** The program SOURCE FILE a module-namespace expression denotes: the
 * receiver is an identifier (an `import * as ns` / `export * as ns`
 * binding — re-export chains resolve through getAliasedSymbol) or a
 * property access whose member itself names a module (`agg.ns` where agg
 * re-exports `* as ns`), and the alias chain lands on a module symbol
 * whose declaration is a NON-DECLARATION source file of this program.
 * Builtin/stdlib module namespaces (string-named ambient modules in
 * .d.ts files) and npm packages answer null — their own chokepoints and
 * fences keep ownership. */
function moduleNsSourceFileOf(lowerer: Lowerer, e: ts.Expression): ts.SourceFile | null {
  const stored = ts.isIdentifier(e)
    ? (lowerer.peekLocal(e)?.type ?? lowerer.globalOf(e)?.type)
    : undefined;
  const mapped = stored ?? lowerer.mapTypeOf(lowerer.typeOf(e));
  const typedSource = mapped ? lowerer.sourceFileOfModuleNamespace(mapped) : null;
  if (typedSource !== null) return typedSource;
  let sym: ts.Symbol | undefined;
  if (ts.isIdentifier(e)) {
    sym = lowerer.checker.getSymbolAtLocation(e);
  } else if (
    ts.isPropertyAccessExpression(e) &&
    e.questionDotToken === undefined &&
    ts.isIdentifier(e.name)
  ) {
    sym = lowerer.checker.getSymbolAtLocation(e.name);
  }
  if (!sym) return null;
  // The import binding's own declaration stays in view: a package scriptc
  // implements itself (package-shims.ts) types through a declaration
  // file the alias resolves to, while the import compiles the shim.
  const bindingDecls = sym.declarations;
  if (sym.flags & ts.SymbolFlags.Alias) sym = lowerer.checker.getAliasedSymbol(sym);
  for (const d of sym.declarations) {
    if (
      sym.flags & ts.SymbolFlags.ValueModule &&
      ts.isSourceFile(d) &&
      !d.isDeclarationFile &&
      lowerer.fileTag.has(d)
    ) {
      return d;
    }
    // A symbol MERGED with type-world declarations (`export type Drink =
    // ...; export * as Drink from "./constants"`) does not alias-resolve
    // to the bare module symbol — but its namespace-import/export
    // declaration still names the module: resolve through the statement's
    // own specifier.
    if (ts.isNamespaceImport(d) || ts.isNamespaceExport(d)) {
      const stmt = ts.isImportClause(d.parent) ? d.parent.parent : d.parent;
      if (
        (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
        stmt.moduleSpecifier !== undefined &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const dep = lowerer.facts.importedModule(
          ts.getSourceFileOfNode(d),
          stmt.moduleSpecifier.text,
        );
        if (dep && !dep.isDeclarationFile && lowerer.fileTag.has(dep)) return dep;
      }
    }
  }
  for (const d of bindingDecls) {
    if (!ts.isNamespaceImport(d)) continue;
    const stmt = d.parent?.parent;
    if (
      stmt === undefined ||
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier)
    )
      continue;
    const from = ts.getSourceFileOfNode(d);
    if (packageShimFor(from.fileName, stmt.moduleSpecifier.text) === null) continue;
    const dep = lowerer.facts.importedModule(from, stmt.moduleSpecifier.text);
    if (dep && !dep.isDeclarationFile && lowerer.fileTag.has(dep)) return dep;
  }
  return null;
}

/** The CommonJS module a JavaScript namespace import binding names
 * (`import * as ns from "./m.cjs"`, `ns`), or null. */
export function cjsNamespaceImportDep(lowerer: Lowerer, e: ts.Expression): ts.SourceFile | null {
  if (!ts.isIdentifier(e)) return null;
  const decl = lowerer.checker.getSymbolAtLocation(e)?.declarations.find(ts.isNamespaceImport);
  const stmt = decl?.parent?.parent;
  if (
    decl === undefined ||
    stmt === undefined ||
    !ts.isImportDeclaration(stmt) ||
    !ts.isStringLiteral(stmt.moduleSpecifier)
  )
    return null;
  const from = ts.getSourceFileOfNode(decl);
  const dep = lowerer.facts.importedModule(from, stmt.moduleSpecifier.text);
  return dep !== null &&
    !dep.isDeclarationFile &&
    lowerer.fileTag.has(dep) &&
    isCjsJsFile(dep, lowerer.program)
    ? dep
    : null;
}

/** True when a namespace receiver is more than a reference to a binding
 * (`ns`, `A.B.C`): an expression whose value is a module's namespace, such
 * as `await import("./m")`. Evaluating it is part of the access (the
 * dynamic import evaluates the module there). */
export function nsReceiverEvaluates(receiver: ts.Expression): boolean {
  let e = withoutParenthesesTypeWrappers(receiver);
  while (ts.isPropertyAccessExpression(e) && e.questionDotToken === undefined)
    e = withoutParenthesesTypeWrappers(e.expression);
  return !ts.isIdentifier(e);
}

/** The member identifier of a qualified namespace reference, when `access`
 * reads a member declared in a lowered (or type-only) namespace block —
 * or an EXPORT of a program module read through its namespace-import
 * binding (`import * as ns from "./m"; ns.f`): the checker binds the
 * member name to the exporter's own symbol either way. Callers delegate
 * the actual lowering to the identifier paths — the member NAME resolves
 * through resolveValueSymbol exactly like a bare reference (globals,
 * function values, classes, generic functions). Module-namespace member
 * reads are LIVE bindings in Node (the namespace object's properties
 * alias the exporter's storage), which is exactly what resolving to the
 * exporter's module global gives. */
export function nsMemberIdentOf(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  /** The caller evaluates the receiver itself (nsReceiverEvaluates). */
  receiverEvaluated = false,
): ts.Identifier | null {
  if (access.questionDotToken !== undefined) return null;
  if (!ts.isIdentifier(access.name)) return null;
  // The member's name alone stands for the whole access only when
  // evaluating the receiver does nothing: `(await import("./m")).f` loads
  // the module before it reads `f`.
  if (!receiverEvaluated && nsReceiverEvaluates(access.expression)) return null;
  const memberSym = lowerer.checker.getSymbolAtLocation(access.name);
  if (!memberSym) return null;
  // A CommonJS module's namespace has the names Node's lexer detects, with
  // the values they had when the module finished evaluating; the member
  // then reads like the named import `import { name }`. `default` is
  // module.exports itself.
  const cjs = cjsNamespaceImportDep(lowerer, access.expression);
  if (cjs !== null) {
    const { names } = lowerer.cjsNamespaceOf(cjs);
    const name = access.name.text;
    // A name a FUNCTION assigns during the module's evaluation is a member
    // of the finished namespace too (Node's namespace keeps the end-of-init
    // values); the read lowers like the named import, which already reads
    // the exporter's binding.
    return name !== "default" && names.has(name) ? access.name : null;
  }
  // `default` has no binding to resolve (the default export's symbol is not
  // a value the identifier path can lower). A dynamic namespace receiver
  // reads it by key from the namespace object instead
  // (property-access.ts boxes moduleNs receivers).
  if (
    receiverEvaluated &&
    access.name.text === "default" &&
    lowerer.resolveValueSymbol(access.name) === null
  )
    return null;
  if (nsBlockKindOfSymbol(lowerer, memberSym) !== null) return access.name;
  if (moduleNsSourceFileOf(lowerer, access.expression) !== null) return access.name;
  return null;
}

/** The snapshot slot a namespace read observes when the member is one the
 * CommonJS module's functions assign (registerCjsNamespaceSnapshotGlobals:
 * Node's namespace object keeps the values `module.exports` held when the
 * module finished evaluating). Null for members nothing reassigns — their
 * live export storage IS the snapshot — and for receivers that are not a
 * namespace-import binding. */
export function cjsNamespaceMemberSnapshotOf(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrGlobal | null {
  if (lowerer.cjsNamespaceMemberSnapshots.size === 0) return null;
  if (access.questionDotToken !== undefined || !ts.isIdentifier(access.name)) return null;
  const dep = cjsNamespaceImportDep(lowerer, access.expression);
  if (dep === null) return null;
  return lowerer.cjsNamespaceMemberSnapshots.get(dep)?.get(access.name.text)?.snapshot ?? null;
}

/** The ROOT identifier of a qualifier chain that denotes a user-file
 * AMBIENT namespace (every value declaration an ambient identifier-named
 * ModuleDeclaration outside the stdlib/@types surface), or null. Reads
 * through it compile to Node's ReferenceError naming the root — the
 * ambient namespace object never exists at runtime. */
export function ambientNsRootOf(lowerer: Lowerer, e: ts.Expression): ts.Identifier | null {
  let root: ts.Expression = e;
  while (ts.isPropertyAccessExpression(root) && root.questionDotToken === undefined) {
    root = root.expression;
  }
  if (!ts.isIdentifier(root)) return null;
  let sym = lowerer.checker.getSymbolAtLocation(root);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = lowerer.checker.getAliasedSymbol(sym);
  if (!sym || !(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)))
    return null;
  if (lowerer.isStdlibSymbol(sym)) return null;
  const decls = sym.declarations;
  if (decls.length === 0) return null;
  for (const d of decls) {
    // A namespace declaration, or the fundule/clazzdule merge partners
    // (`declare function B(): ...; declare namespace B { ... }`) — every
    // declaration must be AMBIENT in a user program file for the root to
    // be a nothing-defines-it name.
    if (!ts.isModuleDeclaration(d) && !ts.isFunctionDeclaration(d) && !ts.isClassDeclaration(d)) {
      return null;
    }
    if (ts.isModuleDeclaration(d) && !ts.isIdentifier(d.name)) return null;
    if (ts.getSourceFileOfNode(d).isDeclarationFile) return null; // lib/@types keep their own fences
    if (
      ts.isModuleDeclaration(d)
        ? !isAmbientModuleDecl(d)
        : !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)
    ) {
      return null;
    }
  }
  return root;
}

/** The root identifier of a chain whose namespace is declared only in
 * declaration files and is not imported from anywhere (`declare namespace
 * Lib { ... }` in a project's .d.ts): Node erases every declaration, so the
 * name has no runtime object and the read throws the catchable
 * ReferenceError "<name> is not defined". Import bindings resolve through
 * an alias and keep their module path. */
export function declarationOnlyGlobalNsRootOf(
  lowerer: Lowerer,
  e: ts.Expression,
): ts.Identifier | null {
  let root: ts.Expression = e;
  while (ts.isPropertyAccessExpression(root) && root.questionDotToken === undefined) {
    root = root.expression;
  }
  while (ts.isParenthesizedExpression(root)) root = root.expression;
  if (!ts.isIdentifier(root)) return null;
  const sym = lowerer.checker.getSymbolAtLocation(root);
  if (!sym || (sym.flags & ts.SymbolFlags.Alias) !== 0) return null;
  if (!(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))) return null;
  if (lowerer.isStdlibSymbol(sym)) return null;
  const decls = sym.declarations;
  if (decls.length === 0) return null;
  return decls.every(
    (d) => ts.isModuleDeclaration(d) && ts.getSourceFileOfNode(d).isDeclarationFile,
  )
    ? root
    : null;
}

/** The ROOT identifier of an expression whose FIRST runtime step is a read
 * Node cannot serve — the `declare const __VERSION__` stance's CHAIN form,
 * widened over every chain shape whose root evaluates first. Three root
 * families qualify:
 *
 *   - an initializer-less AMBIENT variable (`declare const/let/var x: T;`)
 *     in a user program file — Node erases the declaration entirely, so
 *     the root read throws the catchable ReferenceError "<name> is not
 *     defined";
 *   - an ambient `declare function` nothing defines (the same erasure,
 *     ambientUndefinedFnSymbolOf);
 *   - a TRAP BINDING (lowerer.trapBindings) — a binding whose own initializer
 *     provably threw before producing a value, so module init unwound and
 *     no reference to it can ever execute (any lowering is sound there;
 *     the trap keeps the shape honest if reachability analysis is wrong).
 *
 * The walk steps through parens, non-null/as/satisfies assertions,
 * property and element accesses (OPTIONAL chains included — `?.` guards
 * null/undefined AFTER a successful read; it cannot guard the root's own
 * ReferenceError), calls and `new` (the callee evaluates before any
 * argument), instantiation expressions, and tagged templates (the tag
 * evaluates first). A manifest-validated direct FFI call is the narrow
 * exception: its ambient declaration supplies a native implementation, so
 * the call itself is not an undefined-root read and outer transparent chains
 * retain that native result. Callers lower every other whole expression to
 * the root's throw, typed by the use site — and never lower the arguments,
 * exactly the order Node dies in. Null for stdlib/@types roots (their own
 * chokepoints stand) and anything declared with a value. */
export function ambientUndefVarRootOf(lowerer: Lowerer, e: ts.Expression): ts.Identifier | null {
  let root: ts.Expression = e;
  for (;;) {
    if (
      ts.isParenthesizedExpression(root) ||
      ts.isNonNullExpression(root) ||
      ts.isAsExpression(root) ||
      ts.isSatisfiesExpression(root) ||
      ts.isTypeAssertion(root)
    ) {
      root = root.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
      root = root.expression;
      continue;
    }
    if (ts.isCallExpression(root) || ts.isNewExpression(root)) {
      // A configured native binding owns this exact call node. Do not walk
      // into its signature-only declaration: the call produces a native
      // result, and normal call lowering must retain its ffiCall IR.
      if (ts.isCallExpression(root) && lowerer.ownsFfiCall(root)) return null;
      root = root.expression;
      continue;
    }
    if (ts.isExpressionWithTypeArguments(root)) {
      root = root.expression;
      continue;
    }
    if (ts.isTaggedTemplateExpression(root)) {
      root = root.tag;
      continue;
    }
    break;
  }
  if (!ts.isIdentifier(root)) return null;
  // A Node 24 global the compiler supplies a value for (host-global-values.ts):
  // Node defines it, so the root is not an ambient-undefined name and the
  // chain's ordinary lowering reads that value. A call or `new` over it is the
  // one use that refuses, reported by the identifier/member read hook.
  if (NODE_GLOBALS_WITHOUT_NATIVE.has(root.text)) return null;
  // PROBE resolution: every caller asks "is this chain ambient-rooted?"
  // and proceeds to its ordinary lowering on a null answer — so the
  // question must not carry resolution's side effects. Bare
  // resolveValueSymbol flushes the root's DEFERRED collection
  // diagnostics onto the build (reached-only-by-the-probe declarations
  // reported eagerly — collectGlobals runs this walk on every
  // initializer) and throws the cross-block merged-namespace fence's
  // PoisonError out of collection entirely. The collect-phase guard
  // suppresses both; the ordinary lowering that follows a null answer
  // re-resolves with full effects at its own site.
  const wasCollecting = lowerer.collecting;
  lowerer.collecting = true;
  try {
    const sym = lowerer.resolveValueSymbol(root);
    if (!sym) return null;
    if (lowerer.trapBindings.has(sym)) return root;
    if (lowerer.isStdlibSymbol(sym))
      return isNodeUndefinedGlobalRoot(lowerer, root, sym) ? root : null;
    if (ambientUndefinedFnSymbolOf(lowerer, root) !== null) return root;
    const decls = sym.declarations;
    if (decls.length === 0) return null;
    for (const d of decls) {
      if (!ts.isVariableDeclaration(d) || d.initializer !== undefined) return null;
      if (ts.getSourceFileOfNode(d).isDeclarationFile) return null; // lib/@types keep their own fences
      if (!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)) return null;
    }
    return root;
  } finally {
    lowerer.collecting = wasCollecting;
  }
}

/** True when `ident` reads a global the program type-checks against the
 * library declarations and Node 24 does not define by default: the ESNext
 * temporal global (TS 7's lib slice, which program.ts adds only to programs
 * that name it), `localStorage` and `sessionStorage` (behind a flag in Node
 * 24), a global of a host other than Node that the project's declarations
 * name. Node's read throws the catchable ReferenceError "<name> is not
 * defined", so every chain rooted here lowers to that throw, `typeof`
 * answers "undefined" (typeof.ts) and the global object has no such
 * property. Which names those are comes from the census of the pinned Node
 * (node-values.ts), not from a list. */
export function isNodeUndefinedGlobalRoot(
  lowerer: Lowerer,
  ident: ts.Identifier,
  sym: ts.Symbol | undefined | null,
): boolean {
  // The name is the global's own: a binding that resolves to a global under
  // another name (`const processAlias = require("node:process")`, a default
  // import of node:process) reads that global, which Node defines.
  return (
    sym !== undefined &&
    sym !== null &&
    ts.symbolName(sym) === ident.text &&
    nodeUndefinedGlobalName(ident.text) &&
    lowerer.isStdlibSymbol(sym) &&
    declaresGlobal(sym)
  );
}

/** Whether `sym` is a binding of the global scope: declared at the top of a
 * script declaration file or inside `declare global`. An import binding
 * and an export of an ambient module (`declare module "node:fs"`) are
 * library symbols too, and are not globals. */
function declaresGlobal(sym: ts.Symbol): boolean {
  if ((sym.flags & ts.SymbolFlags.Alias) !== 0) return false;
  const declarations = sym.declarations.filter(
    (decl) => !ts.isInterfaceDeclaration(decl) && !ts.isTypeAliasDeclaration(decl),
  );
  return declarations.length > 0 && declarations.every(inGlobalScope);
}

/** Whether `decl` declares its binding in the global scope: at the top of a
 * SCRIPT source file (a `.d.ts` listed in the project's files, a plain
 * script) or inside a `declare global` block. A module file's top-level
 * declaration and an ambient module's are module-scoped. */
export function inGlobalScope(decl: ts.Node): boolean {
  // The scope a binding declaration introduces its name in: a variable's is
  // three levels up (declaration list, statement), the others' one. A
  // property of a declared object type (`execArgv` in `declare var process:
  // { … }`) is a member, not a binding.
  let scope: ts.Node | undefined;
  if (ts.isVariableDeclaration(decl)) scope = decl.parent?.parent?.parent;
  else if (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) scope = decl.parent;
  // An ambient module (`declare module "node:http"`) is what a default or
  // namespace import resolves to: a module, not a global.
  else if (ts.isModuleDeclaration(decl) && ts.isIdentifier(decl.name)) scope = decl.parent;
  if (scope === undefined) return false;
  if (ts.isSourceFile(scope)) return scope.externalModuleIndicator === undefined;
  // `declare global { … }`
  const owner = ts.isModuleBlock(scope) ? scope.parent : undefined;
  return (
    owner !== undefined &&
    ts.isModuleDeclaration(owner) &&
    ts.isIdentifier(owner.name) &&
    owner.name.text === "global"
  );
}

/** True when `access` is `globalThis.<name>` (through any spelling of the
 * global object) for such a global: the property read answers undefined. */
export function nodeUndefinedGlobalProperty(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): boolean {
  const name = stdlibGlobalNameOf(lowerer, access);
  return name !== null && name !== "globalThis" && nodeUndefinedGlobalName(name);
}

/** Whether the library declarations' global `name` is one Node 24 does not
 * define by default. The CommonJS wrapper bindings are not properties of the
 * global object either, but a CommonJS module has them, so they are not
 * undefined names; scriptc's own primitives are declared for the compiler
 * and are not Node's. A name the global object inherits from
 * Object.prototype (`toString`) is not undefined either: the checker
 * resolves `globalThis.toString` to the library's Object member. */
export function nodeUndefinedGlobalName(name: string): boolean {
  return (
    nodeGlobalKind(name) === null &&
    !globalObjectInherits(name) &&
    !COMMONJS_MODULE_BINDINGS.has(name) &&
    !SCRIPTC_PRIMITIVE_GLOBALS.has(name)
  );
}

/** The globals ambient/scriptc.d.ts and ambient/scriptc-overrides.d.ts
 * declare for the compiler itself. */
const SCRIPTC_PRIMITIVE_GLOBALS: ReadonlySet<string> = new Set([
  "comptime",
  "__scriptcInferredCollections",
]);

/** The declaration-classification form of ambientUndefVarRootOf: the root
 * that makes `decl` a TRAP BINDING — its initializer provably throws the
 * root's ReferenceError, so the binding never holds a value and needs no
 * storage — with the storage question answered honestly: a binding the
 * program WRITES anywhere keeps ordinary storage instead, because the
 * no-storage stance would fence every write site ("assignment to 'x'
 * (not a writable local or module global)") where the ordinary lowering
 * compiles them (`declare const numLiteral: 0; let t1 = numLiteral;
 * t1 = t1 + 42` — the literal-widening corpus shape). The writes still
 * never RUN either way — module init unwinds at the declaration's throw,
 * which the initializer READ lowers to through the ordinary chain walk
 * (lower-exprs) — so runtime semantics are identical; only the binding's
 * storage story changes.
 *
 * The decline is exactly as wide as its rationale: it only buys anything
 * when ordinary storage COMPILES, so a written binding whose declared
 * type has no static mapping keeps the trap claim (registration would
 * only trade the compiling no-storage stance for a guaranteed SC2009 on
 * a value that never exists — `var x = a(); x = y` over the recursive
 * interface pair, recursiveInheritance2). bindingEverWritten itself
 * skips the write forms the no-storage lowering already compiles (a
 * statement-position `x = <ambient-rooted chain>` IS the RHS root's
 * throw — lowerExprStatement never touches the target's storage). */
export function trapDeclRootOf(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): ts.Identifier | null {
  if (decl.initializer === undefined) return null;
  const root = ambientUndefVarRootOf(lowerer, decl.initializer);
  if (root === null) return null;
  for (const nameNode of boundIdentifiersOf(decl.name)) {
    const sym = lowerer.checker.getSymbolAtLocation(nameNode);
    if (sym && bindingEverWritten(lowerer, sym, ts.getSourceFileOfNode(decl))) {
      const mapped = lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(sym));
      if (mapped !== null && mapped.kind !== "void") return null;
    }
  }
  return root;
}

/** True when any identifier resolving to `sym` sits in a WRITE position in
 * `sf` (module-scope bindings cannot be written from other modules — ESM
 * imported bindings are read-only): an assignment LHS (compound forms
 * included), a destructuring-assignment element, ++/--, or a bare
 * for-in/of cursor. Resolution is plain getSymbolAtLocation — a probe
 * must not flush deferred diagnostics or fence.
 *
 * One write form does NOT count: a statement-position plain `=` whose
 * RHS chain roots at an ambient-undefined name. That statement lowers to
 * the RHS root's throw before any target resolution (lowerExprStatement's
 * first claim — Node evaluates the RHS first and dies there), so it never
 * needs the binding's storage and cannot justify declining the trap claim
 * (`export let c = obj["prop"]<T>\`…\`; c = obj.prop<T>\`…\`` — the
 * taggedTemplatesWithTypeArguments1 shape, where the decline pushed the
 * initializer into an ordinary lowering that fences). ambientUndefVarRootOf
 * carries its own collect-guard, so the extra question stays a probe. */
function bindingEverWritten(lowerer: Lowerer, sym: ts.Symbol, sf: ts.SourceFile): boolean {
  const symText = ts.symbolName(sym);
  const namesSym = (e: ts.Node): boolean =>
    ts.isIdentifier(e) && e.text === symText && lowerer.checker.getSymbolAtLocation(e) === sym;
  const patternWrites = (target: ts.Node): boolean => {
    if (namesSym(target)) return true;
    let hit = false;
    const walk = (m: ts.Node): void => {
      if (hit) return;
      if (namesSym(m)) hit = true;
      else ts.forEachChild(m, walk);
    };
    ts.forEachChild(target, walk);
    return hit;
  };
  let written = false;
  const visit = (n: ts.Node): void => {
    if (written) return;
    if (ts.isBinaryExpression(n)) {
      const k = n.operatorToken.kind;
      if (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) {
        let lhs: ts.Expression = n.left;
        while (ts.isParenthesizedExpression(lhs)) lhs = lhs.expression;
        const throwsBeforeTheWrite = (): boolean => {
          if (k !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(lhs)) return false;
          let p: ts.Node | undefined = n.parent;
          while (ts.isParenthesizedExpression(p)) p = p.parent;
          if (!ts.isExpressionStatement(p)) return false;
          return ambientUndefVarRootOf(lowerer, n.right) !== null;
        };
        if (namesSym(lhs)) {
          if (!throwsBeforeTheWrite()) written = true;
        } else if (ts.isArrayLiteralExpression(lhs) || ts.isObjectLiteralExpression(lhs)) {
          if (patternWrites(lhs)) written = true;
        }
      }
    } else if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      let op: ts.Expression = n.operand as ts.Expression;
      while (ts.isParenthesizedExpression(op)) op = op.expression;
      if (namesSym(op)) written = true;
    } else if (
      (ts.isForOfStatement(n) || ts.isForInStatement(n)) &&
      !ts.isVariableDeclarationList(n.initializer)
    ) {
      let t: ts.Node = n.initializer;
      while (ts.isParenthesizedExpression(t as ts.Expression))
        t = (t as ts.ParenthesizedExpression).expression;
      if (
        namesSym(t) ||
        ((ts.isArrayLiteralExpression(t) || ts.isObjectLiteralExpression(t)) && patternWrites(t))
      ) {
        written = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(sf, visit);
  return written;
}

/** ambientUndefReadType's CONTEXTUAL fallback: when the use site's own
 * type has no mapping (an `any`-typed member off a narrowed ambient), the
 * type the value flows INTO types the throw instead — sound because the
 * read never returns, so the typed dummy is never observed. */
export function contextualUndefReadType(lowerer: Lowerer, node: ts.Expression): IrType | null {
  const ctx = lowerer.checker.getContextualType(node);
  const mapped = ctx ? lowerer.mapTypeOf(ctx) : null;
  if (mapped && mapped.kind !== "void" && !lowerer.typeNamesUnregisteredClass(mapped))
    return mapped;
  return null;
}

/** The IR type an ambient-namespace undefRead carries at `node`: the use
 * site's mapped type when it has one, the F64 dummy when the value is
 * DISCARDED anyway (expression-statement position — the bare `Foo.a;`
 * reads conformance tests are full of), null otherwise (the callers fall
 * through to their ordinary fences). The read always throws, so the typed
 * dummy is never observed. */
export function ambientUndefReadType(lowerer: Lowerer, node: ts.Node): IrType | null {
  const declared = lowerer.mapTypeOf(lowerer.typeOf(node));
  // A type naming an UNREGISTERED class (an ambient class's instance —
  // nothing collected a shape) would make the emitter name a struct that
  // does not exist; the F64 dummy serves discarded positions instead.
  if (declared && declared.kind !== "void" && !lowerer.typeNamesUnregisteredClass(declared)) {
    return declared;
  }
  const p = node.parent;
  if (p !== undefined && ts.isExpressionStatement(p)) return F64;
  return null;
}

/** The symbol of a variable a program file declares ambiently without
 * an initializer (`declare const Bun: ...`), which nothing defines: Node
 * erases the declaration, so a read throws the catchable ReferenceError
 * "<name> is not defined" and typeof answers "undefined". Null for other
 * identifiers, including the standard library's declarations, which
 * describe real runtime values. */
export function ambientUndefinedVarSymbolOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): ts.Symbol | null {
  // An island package's `declare const` is defined by its JavaScript, which
  // runs in the island.
  if (isIslandImportBinding(lowerer, ident)) return null;
  // A Node 24 global (host-globals.ts): Node defines it and the compiler
  // answers its reads with the constructor value (host-global-values.ts).
  if (NODE_GLOBALS_WITHOUT_NATIVE.has(ident.text)) return null;
  const sym = lowerer.resolveValueSymbol(ident);
  const decl = sym ? sym.declarations[0] : undefined;
  if (
    sym === null ||
    decl === undefined ||
    lowerer.isStdlibSymbol(sym) ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer !== undefined ||
    !(ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient)
  )
    return null;
  return sym;
}

/** A GLOBAL an ambient declaration of a TYPES-ONLY package introduces and
 * nothing defines: a `declare class XRWebGLLayer` in @types/webxr, which
 * @types/three pulls in for its WebXR surface. Node provides only the
 * globals its runtime ships, and a DefinitelyTyped declaration is not an
 * import — the reference is an ordinary global lookup, so a read throws the
 * catchable ReferenceError "<name> is not defined" and typeof answers
 * "undefined". Null for the standard library, for Node's own types, and for
 * anything a program or an island defines. */
export function ambientTypesOnlyGlobalSymbolOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): ts.Symbol | null {
  // A Node 24 global (host-globals.ts): Node defines it and the compiler
  // answers its reads with the constructor value.
  if (NODE_GLOBALS_WITHOUT_NATIVE.has(ident.text)) return null;
  const sym = lowerer.resolveValueSymbol(ident);
  if (sym === null || lowerer.isStdlibSymbol(sym)) return null;
  let sawDeclaration = false;
  for (const decl of sym.declarations) {
    const sf = ts.getSourceFileOfNode(decl);
    // A global of a types-only package: a `.d.ts` script (not a module) of
    // an @types umbrella other than Node's own, at the file's top level.
    if (
      !sf.isDeclarationFile ||
      ts.isExternalModule(sf) ||
      isNodeTypesPath(sf.fileName) ||
      decl.parent === undefined ||
      !ts.isSourceFile(decl.parent)
    )
      return null;
    // Something implements it: the program holds a real value.
    if (
      (ts.isVariableDeclaration(decl) && decl.initializer !== undefined) ||
      (ts.isFunctionDeclaration(decl) && decl.body !== undefined)
    )
      return null;
    // A type-world merge partner (the interface half of a class+interface
    // fundule) carries no Ambient modifier; it declares no value.
    if (
      !ts.isInterfaceDeclaration(decl) &&
      !ts.isTypeAliasDeclaration(decl) &&
      !(ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient)
    )
      return null;
    sawDeclaration = true;
  }
  return sawDeclaration ? sym : null;
}

/** The symbol behind `ident` when it names an ambient `declare function`/** The symbol behind `ident` when it names an ambient `declare function`
 * NOTHING defines: every function declaration on the symbol is body-less
 * and ambient in a USER program file (merge partners — the fundule's
 * ambient namespace, an ambient class — may ride along; type-world
 * declarations don't count). Node erases the declaration entirely, so a
 * reference throws the catchable ReferenceError "<name> is not defined"
 * at the use site — the `declare const` / ambient-namespace undefRead
 * stance. Null for stdlib/@types surfaces (their own chokepoints stand),
 * for overload signatures (an implementation exists), and for anything
 * declared in a .d.ts. */
export function ambientUndefinedFnSymbolOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): ts.Symbol | null {
  const sym = lowerer.resolveValueSymbol(ident);
  if (!sym || !(sym.flags & ts.SymbolFlags.Function)) return null;
  if (lowerer.isStdlibSymbol(sym)) return null;
  // A package shim's runtime intrinsic (lower-calls.ts) is defined.
  if (
    isShimIntrinsicName(ident.text) &&
    sym.declarations.some((d) => isPackageShimFile(ts.getSourceFileOfNode(d).fileName))
  )
    return null;
  let sawFn = false;
  for (const d of sym.declarations) {
    if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue; // type-world merge partners
    if (ts.isFunctionDeclaration(d)) {
      if (d.body) return null; // an implementation exists — not ambient-undefined
      sawFn = true;
    } else if (!ts.isModuleDeclaration(d) && !ts.isClassDeclaration(d)) {
      return null;
    }
    if (ts.getSourceFileOfNode(d).isDeclarationFile) return null;
    if (!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient)) return null;
  }
  return sawFn ? sym : null;
}

/** Node's ReferenceError at an ambient namespace access — the undefRead
 * libCall the ambient `declare const` path already uses, typed by the use
 * site (it always throws; the typed dummy is abandoned by the unwind). */
export function nsUndefRead(
  lowerer: Lowerer,
  rootName: string,
  node: ts.Node,
  type: IrType,
): IrExpr {
  // A root that is really a Node 24 global the native runtime does not
  // provide (host-globals.ts): Node's read succeeds, so the ReferenceError
  // this would emit is the wrong answer. Reads answer the constructor value
  // before reaching here (host-global-values.ts); a use that still lands on
  // this path refuses (SC2020, reason "host-global").
  if (NODE_GLOBALS_WITHOUT_NATIVE.has(rootName)) lowerer.hostGlobalFence(rootName, node);
  const loc = locOf(node);
  return {
    kind: "libCall",
    fn: "global.undefRead",
    args: [{ kind: "strLit", value: rootName, type: STRING, loc }],
    type,
    loc,
  };
}

/** The symbol of a NAME whose declarations are all AMBIENT value forms
 * TypeScript erases and nothing implements — `declare class`,
 * `declare namespace` (including a `declare global { … }` augmentation),
 * `declare enum`, or an initializer-less `declare let/var/const` /
 * body-less `declare function` in a declaration file. Node has no binding
 * for such a name, so `typeof <name>` answers "undefined" (typeof an
 * unresolvable reference never throws, ECMA-262), even though the checker
 * types the name. Null for the standard library and Node's own types,
 * imports and aliases, island bindings, and any declaration that carries
 * a runtime value or implementation. */
export function ambientErasedValueSymbolOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): ts.Symbol | null {
  if (lowerer.isStdlibSymbol(lowerer.checker.getSymbolAtLocation(ident))) return null;
  if (NODE_GLOBALS_WITHOUT_NATIVE.has(ident.text)) return null;
  if (isIslandImportBinding(lowerer, ident)) return null;
  const checkerSym = lowerer.checker.getSymbolAtLocation(ident);
  if (checkerSym === undefined || (checkerSym.flags & ts.SymbolFlags.Alias) !== 0) return null;
  const sym = lowerer.resolveValueSymbol(ident);
  if (!sym) return null;
  // The variable and function forms keep their own narrower predicates
  // (they exclude package-shim intrinsics and define the exact message).
  if (ambientUndefinedVarSymbolOf(lowerer, ident) || ambientUndefinedFnSymbolOf(lowerer, ident))
    return sym;
  let sawErased = false;
  for (const d of sym.declarations) {
    // Type-world partners of a value declaration declare no value.
    if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) continue;
    if (!ambientDeclarationNode(d)) return null;
    if (ts.isModuleDeclaration(d) || ts.isClassDeclaration(d) || ts.isEnumDeclaration(d)) {
      sawErased = true;
      continue;
    }
    if (ts.isVariableDeclaration(d) && d.initializer === undefined) {
      sawErased = true;
      continue;
    }
    if (ts.isFunctionDeclaration(d) && d.body === undefined) {
      sawErased = true;
      continue;
    }
    return null;
  }
  return sawErased ? sym : null;
}

/** Whether a declaration is AMBIENT in TypeScript's sense: it carries the
 * `declare` modifier itself or an ancestor does (`declare global { … }`
 * passes it down), or it lives in a declaration file. */
function ambientDeclarationNode(declaration: ts.Node): boolean {
  for (let node: ts.Node | undefined = declaration; node !== undefined; node = node.parent) {
    if ((ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) !== 0) return true;
    if (ts.isSourceFile(node)) return node.isDeclarationFile;
  }
  return false;
}

/** True when `node` executes during module INIT (top-level statement
 * position — namespace bodies included — not inside any function-like
 * body). Class static blocks and field initializers count as init-time:
 * static blocks literally are, and over-fencing an early instance-field
 * read is conservative, never wrong output. */
function initExecutingPosition(node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent) {
    if (ts.isFunctionLike(p)) return false;
    if (ts.isSourceFile(p)) break;
  }
  return true;
}

function earliestSameFileDeclStart(lowerer: Lowerer, sym: ts.Symbol, sf: ts.SourceFile): number {
  let earliest = Infinity;
  for (const d of sym.declarations) {
    if (ts.getSourceFileOfNode(d) === sf) earliest = Math.min(earliest, ts.tokenStartOfNode(d));
  }
  return earliest;
}

/** The source-order guard for one import=-alias segment (or a bare alias
 * use): the alias statement captures its target's CURRENT value, so an
 * init-position use above the alias — or an alias above its target — would
 * observe what Node leaves uninitialized. A use written above the alias
 * inside a function is no better off when the function runs later: Node's
 * transform binds only the references below the alias statement to it and
 * leaves the ones above unbound, so they throw ReferenceError whenever
 * they run, where a read of the alias's storage would answer a value (or
 * read storage nothing has filled). Fences instead of diverging. */
export function fenceEarlyAliasUse(lowerer: Lowerer, ident: ts.Identifier, refNode: ts.Node): void {
  const sym = lowerer.checker.getSymbolAtLocation(ident);
  if (!sym || !(sym.flags & ts.SymbolFlags.Alias)) return;
  const aliasDecl = sym.declarations.find(ts.isImportEqualsDeclaration);
  if (!aliasDecl || ts.isExternalModuleReference(aliasDecl.moduleReference)) return;
  const sf = ts.getSourceFileOfNode(refNode);
  if (ts.getSourceFileOfNode(aliasDecl) !== sf) return; // cross-file: module init order applies
  const atInit = initExecutingPosition(refNode);
  const aliasStart = ts.tokenStartOfNode(aliasDecl);
  if (ts.tokenStartOfNode(refNode) < aliasStart) {
    lowerer.unsupported(
      "SC1090",
      refNode,
      atInit
        ? `reading '${ident.text}' above its \`import ${ident.text} = ...\` alias (Node binds the alias at its statement — this read would observe an uninitialized binding; move it below the alias)`
        : `the reference to '${ident.text}' in a function written above \`import ${ident.text} = ...\` (Node's transform binds only the references below the alias statement — this one throws ReferenceError whenever the function runs; move the alias above the function)`,
    );
  }
  if (!atInit) return;
  // The alias itself must run AFTER its target exists: a namespace target
  // needs a contributing block above the alias, a value target its
  // declaration.
  const target = lowerer.checker.getAliasedSymbol(sym);
  const targetStart = earliestSameFileDeclStart(lowerer, target, sf);
  if (targetStart !== Infinity && aliasStart < targetStart) {
    lowerer.unsupported(
      "SC1090",
      refNode,
      `the \`import ${ident.text} = ...\` alias above its target's declaration (Node binds the alias at its statement, when the target is still uninitialized; move the alias below the target)`,
    );
  }
}

/** The source-order guard for a qualified namespace-member reference in
 * init-executing position: the member's declaration (and every import=
 * alias segment in the qualifier chain) must precede the reference —
 * Node's namespace bodies run in source order, and `N.x` above the
 * declaring statement observes an uninitialized binding (undefined member
 * reads, TypeErrors on calls) that static resolution cannot reproduce.
 * Function-body references are exempt: they take the module-globals stance
 * the compiler already takes for top-level consts read through early
 * calls. */
export function fenceEarlyNsMemberRef(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  memberSym: ts.Symbol,
): void {
  if (!initExecutingPosition(access)) return;
  // A MODULE namespace member read (`import * as ns; ns.member`) observes
  // the module's initialization state, not a namespace body's source
  // order: the exported binding is the exporter's own storage, and the
  // import-cycle and module early-binding passes check it exactly when the
  // read can run before its declaration. The fence below would misread a
  // member the receiver re-exports from the reading file as a same-file
  // namespace-body order violation.
  if (moduleNsSourceFileOf(lowerer, access.expression) !== null) return;
  const sf = ts.getSourceFileOfNode(access);
  const refStart = ts.tokenStartOfNode(access);
  const memberStart = earliestSameFileDeclStart(lowerer, memberSym, sf);
  if (memberStart !== Infinity && refStart < memberStart) {
    lowerer.unsupported(
      "SC1090",
      access,
      `reading namespace member '${access.name.text}' above its declaration (Node evaluates namespace bodies in source order — this read would observe an uninitialized binding; move it below the declaring block)`,
    );
  }
  // Alias segments in the qualifier chain (`C.a.Origin` where `a` is
  // `import a = A`): each captures its target at ITS statement.
  for (let e: ts.Expression = access.expression; ;) {
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
      fenceEarlyAliasUse(lowerer, e.name, access);
      e = e.expression;
      continue;
    }
    if (ts.isIdentifier(e)) fenceEarlyAliasUse(lowerer, e, access);
    break;
  }
}

/** The cross-block bare-reference fence. tsc's checker puts every
 * exported member of EVERY block of a merged namespace in scope inside
 * every other block, and tsc's own emit rewrites such bare references to
 * the qualified form — but Node's transform (the oracle) does NOT:
 * a bare `f()` in one block referring to `export function f` in a SIBLING
 * block throws ReferenceError at runtime under
 * `--experimental-transform-types`. Static resolution would print what
 * Node crashes on without a diagnostic, so those references fence with the fix in
 * the message. References to members of the SAME block or an ENCLOSING
 * namespace's block are lexically bound in the emitted nesting and lower
 * fine; alias bindings (import=/ESM imports) are exempt here — the alias
 * machinery carries its own guards. Called from resolveValueSymbol with
 * the PRE-alias symbol; property NAMES (qualified reads — runtime
 * property lookups, always fine) never reach it. */
export function fenceCrossBlockNsRef(
  lowerer: Lowerer,
  ident: ts.Identifier,
  symbol: ts.Symbol,
): void {
  if (lowerer.nsBlocks.size === 0 || lowerer.collecting) return;
  if (symbol.flags & ts.SymbolFlags.Alias) return;
  const p = ident.parent;
  if (p !== undefined && ts.isPropertyAccessExpression(p) && p.name === ident) return;
  // The registered blocks enclosing the REFERENCE, innermost first.
  const refBlocks: ts.Node[] = [];
  for (
    let q: ts.Node | undefined = ident.parent;
    q !== undefined && !ts.isSourceFile(q);
    q = q.parent
  ) {
    if (lowerer.nsBlocks.has(q)) refBlocks.push(q);
  }
  for (const d of symbol.declarations) {
    for (
      let q: ts.Node | undefined = d.parent;
      q !== undefined && !ts.isSourceFile(q);
      q = q.parent
    ) {
      if (!lowerer.nsBlocks.has(q)) continue;
      // Declared in a registered block: fine when that block encloses the
      // reference too (same block, or an enclosing namespace's block).
      if (refBlocks.includes(q)) return;
      const nsName = (() => {
        const m = q.parent;
        return m !== undefined && ts.isModuleDeclaration(m) && ts.isIdentifier(m.name)
          ? m.name.text
          : "N";
      })();
      lowerer.unsupported(
        "SC1090",
        ident,
        `the bare reference to '${ident.text}' from a different block of the merged namespace (Node's TypeScript transform does not bind exported members across namespace blocks — it throws ReferenceError where tsc's emit would qualify; write ${nsName}.${ident.text})`,
      );
    }
  }
}

/** Assignment-target resolution for namespace-qualified writes
 * (`N.x = v`, `N.x += v`, `N.x++`): the member's module global — exported
 * `let` members are ordinary mutable globals (tsc already rejected writes
 * to consts/functions/classes through the qualifier). Null when `access`
 * is not a lowered-namespace member at all; a member whose declaration
 * never registered storage takes the blocked-binding cascade. */
export function nsWritableTarget(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): { id: string; type: IrType } | null {
  const nsMember = nsMemberIdentOf(lowerer, access);
  if (!nsMember) return null;
  // A member of a function+namespace merge is an own property of the
  // function object: `N.x = v` is a callable-member table write, which the
  // write lowering reaches through its callable target (lower-fundule.ts).
  // Declining here keeps the module-global machinery out of it.
  if (funduleMemberOf(lowerer, lowerer.checker.getSymbolAtLocation(nsMember)) !== null) return null;
  const memberSym = lowerer.checker.getSymbolAtLocation(nsMember);
  // An export read through a module namespace object (`import * as ns`):
  // the object is read-only, and Node's assignment throws a TypeError.
  if (memberSym && nsBlockKindOfSymbol(lowerer, memberSym) === null) {
    lowerer.unsupported(
      "SC1090",
      access,
      `assignment to the module namespace member '${nsMember.text}' (module namespace objects are read-only: Node throws a TypeError)`,
    );
  }
  if (memberSym) fenceEarlyNsMemberRef(lowerer, access, memberSym);
  const resolved = lowerer.resolveValueSymbol(nsMember);
  const g = resolved ? lowerer.globalsBySymbol.get(resolved) : undefined;
  if (!g) {
    lowerer.rejectUnresolved(
      nsMember,
      `assignment to namespace member '${nsMember.text}' (not a writable module global)`,
    );
  }
  return { id: g.id, type: g.type };
}

/** lowerStmt's ImportEqualsDeclaration case. The RUNTIME require form
 * keeps its fence (preflight owns the top-level sites; namespace-internal
 * ones land here); `import type x = require(...)` is pure type surface and
 * lowers to nothing. The entity form is pure alias plumbing — references
 * resolve through the checker to the target's own registrations and the
 * statement emits nothing — EXCEPT aliases of MUTABLE bindings and of
 * members of a function+namespace merge: Node's transform emits
 * `var x = N.y` (a snapshot at the alias statement), so collection
 * registered the alias its own const global (keyed by the pre-alias symbol
 * — resolveValueSymbol stops there) and this statement assigns it from the
 * target's storage, exactly when Node does. */
export function lowerImportEquals(
  lowerer: Lowerer,
  stmt: ts.ImportEqualsDeclaration,
): IrStmt | null {
  if (stmt.isTypeOnly) return null;
  if (ts.isExternalModuleReference(stmt.moduleReference)) {
    lowerer.unsupported("SC1013", stmt, "import = require(...) assignments");
  }
  // A BARE-identifier entity target (`import g = f` inside a block):
  // Node emits `var g = f` — the same cross-block bare-reference hole as
  // any other bare use; the shared fence applies at the alias statement.
  if (ts.isIdentifier(stmt.moduleReference)) {
    const refSym = lowerer.checker.getSymbolAtLocation(stmt.moduleReference);
    if (refSym) fenceCrossBlockNsRef(lowerer, stmt.moduleReference, refSym);
  }
  // Node's transform ALWAYS emits `var x = <entity>` — it never elides
  // type-only aliases the way tsc's emit does — so an alias whose entity
  // ROOT names an uninstantiated (type-only or ambient) namespace throws
  // ReferenceError AT THIS STATEMENT under the oracle. Reproduce it
  // exactly: the statement lowers to the undefRead throw and nothing
  // after it in this module's init runs, just like Node.
  {
    let root: ts.Node = stmt.moduleReference;
    while (ts.isQualifiedName(root)) root = root.left;
    if (ts.isIdentifier(root)) {
      let rootSym = lowerer.checker.getSymbolAtLocation(root);
      if (rootSym && rootSym.flags & ts.SymbolFlags.Alias) {
        rootSym = lowerer.checker.getAliasedSymbol(rootSym);
      }
      const kind = rootSym ? nsSymbolRuntimeKind(lowerer, rootSym) : null;
      if (kind === "typeOnly" || kind === "ambient") {
        const loc = locOf(stmt);
        return {
          kind: "exprStmt",
          expr: nsUndefRead(lowerer, root.text, stmt, F64),
          loc,
        };
      }
    }
  }
  const nameSym = lowerer.checker.getSymbolAtLocation(stmt.name);
  const aliasG = nameSym ? lowerer.globalsBySymbol.get(nameSym) : undefined;
  if (nameSym && aliasG) {
    // The snapshot assignment. The target is a mutable binding with its
    // own module global (a namespace `export var` member, a top-level
    // var reached through an alias chain); a target whose declaration
    // never registered storage takes the blocked-binding cascade.
    const target = lowerer.checker.getAliasedSymbol(nameSym);
    const loc = locOf(stmt);
    // A member of a function+namespace merge has no module global: its
    // value is the function object's own property, read where the alias
    // stands (lower-fundule.ts).
    const merged = funduleMemberOf(lowerer, target);
    if (merged !== null) {
      return {
        kind: "assign",
        localId: aliasG.id,
        value: lowerFunduleMemberValue(lowerer, merged, aliasG.type, loc, stmt.name),
        loc,
      };
    }
    const targetG = lowerer.globalsBySymbol.get(target);
    if (!targetG) {
      lowerer.rejectUnresolvedSymbol(
        target,
        stmt.name.text,
        stmt.name,
        `the alias target of '${stmt.name.text}' (no lowered storage)`,
      );
    }
    return {
      kind: "assign",
      localId: aliasG.id,
      value: { kind: "varRef", localId: targetG.id, type: targetG.type, loc },
      loc,
    };
  }
  return null;
}

/** The bare-identifier fence for namespace objects used as VALUES: the
 * namespace has no first-class runtime object here — members lower at
 * their qualified access sites. Ambient namespaces compile to Node's
 * ReferenceError instead when the use site's type maps (the object never
 * exists at runtime). Returns null when `ident` is not a namespace
 * reference at all. */
export function lowerNsIdentifierValue(lowerer: Lowerer, ident: ts.Identifier): IrExpr | null {
  const sym = lowerer.resolveValueSymbol(ident);
  if (!sym || !(sym.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule))) {
    return null;
  }
  if (
    sym.flags &
    (ts.SymbolFlags.Class |
      ts.SymbolFlags.Function |
      ts.SymbolFlags.RegularEnum |
      ts.SymbolFlags.ConstEnum |
      ts.SymbolFlags.Variable)
  ) {
    return null; // merged with a value declaration — its own paths and fences apply
  }
  const ambientRoot = ambientNsRootOf(lowerer, ident);
  if (ambientRoot !== null) {
    const t = ambientUndefReadType(lowerer, ident);
    if (t) return nsUndefRead(lowerer, ambientRoot.text, ident, t);
  }
  if (lowerer.isStdlibSymbol(sym)) return null; // stdlib namespaces keep their chokepoints
  // A MODULE namespace object as a first-class value (`import * as ns`
  // passed/stored/iterated): member accesses resolve statically, but the
  // object itself has no runtime representation — Node's frozen,
  // alphabetically-keyed namespace object is not materialized. Named
  // residual of the SC1013 lowering.
  if (moduleNsSourceFileOf(lowerer, ident) !== null) {
    lowerer.unsupported(
      "SC1013",
      ident,
      `module namespace objects as first-class values (access '${ident.text}' members directly: ${ident.text}.<member>)`,
    );
  }
  lowerer.unsupported(
    "SC1090",
    ident,
    `namespace objects as first-class values (access '${ident.text}' members directly: ${ident.text}.<member>)`,
  );
}
