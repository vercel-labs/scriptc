/* Own properties that JavaScript adds to a native handle: a ChildProcess
 * (execa's mixin assigns `spawned.kill = ...` and defines then/catch/finally
 * with Reflect.defineProperty, and its callers await the child as a
 * thenable), a Date, RegExp, Map, Set, WeakMap, WeakSet, ArrayBuffer,
 * SharedArrayBuffer, FinalizationRegistry or WeakRef (`d = new Date();
 * d.tag = 1`).
 *
 * The runtime keeps such properties in a side table per handle
 * (scr_dyn_handle_props.c). Only programs that can add one link it: a
 * JavaScript write of a property onto a typed handle, or a type-visible
 * definition or integrity call on one. Those programs install the table at
 * start, and their defineProperty, getOwnPropertyDescriptor, thenable await
 * and typed `child.on(event, listener)` calls take the entries that consult
 * it. Every other program lowers exactly as before.
 *
 * A write or definition of a name the handle's class DECLARES is a grant:
 * the compiler censuses the shadowed names per class (`d.getTime = f` on a
 * Date) and hands them to the runtime at start, and the typed readers,
 * calls and deletes of those names go through the checked-dynamic box so
 * the own property wins. Names a builtin algorithm or an implicit
 * conversion reads natively (exec, constructor, then, lastIndex, size, …)
 * keep the refusal, and so does a typed implicit conversion
 * (`String(d)`, `` `${d}` ``, `d == "x"`) of a class whose toString the
 * program replaces. */
import * as ts from "../ts7/adapter.js";
import { constituentTypes } from "../ts7/checker.js";
import { isJsSourceFile, locOf } from "../program.js";
import { literalValues } from "../literal-values.js";
import { withoutParentheses } from "../outer-expressions.js";
import { builtinObjectOf } from "./builtin-member-writes.js";
import { isStdlibGlobal } from "./surfaces.js";
import type { IrExpr, IrFunction, IrLibFn, IrStmt, IrType, SrcLoc } from "../../ir/ir.js";
import { DYN, F64, STRING, VOID } from "../../ir/ir.js";
import { moduleUsesChildProcess } from "../../ir/runtime-features.js";
import { everyStmt, transformStmtList } from "../../ir/traverse.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import { ENTRY_NAME, type Lowerer } from "./lowerer.js";
import type { FunctionCensus } from "./function-census.js";
import { GUARDED_CONSUMERS, consumerName } from "./primitive-wrappers.js";
import {
  childStreamSetsEncoding,
  lowerWithCheckedParams,
} from "./builtins/child-process-methods.js";

/** `child.name = value` in a JavaScript file over a typed child: the write
 * lands in the child's property table through its checked-dynamic box. */
export function lowerChildPropertyWrite(
  lowerer: Lowerer,
  recv: IrExpr,
  target: ts.PropertyAccessExpression,
  value: ts.Expression,
  loc: SrcLoc,
): IrStmt {
  lowerer.writesOntoChildren = true;
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "dyn.keySet",
      args: [
        lowerer.coerceToExpected(recv, DYN),
        { kind: "strLit", value: target.name.text, type: STRING, loc },
        lowerer.lowerExprExpecting(value, DYN),
      ],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `child.kill` as a value in a JavaScript file (`spawned.kill.bind(spawned)`):
 * the method read off the child's checked-dynamic box, which answers a
 * function acting on that child. */
export function lowerChildMethodValue(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(node))) return null;
  const recv = tryLowerExpression(lowerer, node.expression);
  if (recv?.type.kind !== "child") return null;
  lowerer.writesOntoChildren = true;
  const loc = locOf(node);
  return {
    kind: "dynKeyGet",
    value: lowerer.coerceToExpected(recv, DYN),
    key: { kind: "strLit", value: node.name.text, type: STRING, loc },
    type: DYN,
    loc,
  };
}

/** ChildProcess and EventEmitter member names: reads and calls of these on
 * a typed child keep their typed lowering (or its diagnostic) unless the
 * program assigns the name onto a child. */
const CHILD_MEMBERS: ReadonlySet<string> = new Set([
  "addListener",
  "channel",
  "connected",
  "disconnect",
  "emit",
  "eventNames",
  "exitCode",
  "getMaxListeners",
  "kill",
  "killed",
  "listenerCount",
  "listeners",
  "off",
  "on",
  "once",
  "pid",
  "prependListener",
  "prependOnceListener",
  "rawListeners",
  "ref",
  "removeAllListeners",
  "removeListener",
  "send",
  "setMaxListeners",
  "signalCode",
  "spawnargs",
  "spawnfile",
  "stderr",
  "stdin",
  "stdio",
  "stdout",
  "unref",
]);

/** The `Object` or `Reflect` static member `callee` names, spelled
 * `<owner>.<member>` or with a literal bracket key (`Reflect['ownKeys']`),
 * followed through a const alias (`const names = Object.keys`) and chains of
 * them; null when the callee is anything else. */
function builtinStaticOf(lowerer: Lowerer, callee: ts.Expression): string | null {
  let node: ts.Expression = callee;
  for (let hops = 0; hops < 8; hops++) {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = node.expression;
      const member = literalKeyOf(node);
      if (
        member !== null &&
        ts.isIdentifier(owner) &&
        (owner.text === "Object" || owner.text === "Reflect")
      )
        return `${owner.text}.${member}`;
      return null;
    }
    if (!ts.isIdentifier(node)) return null;
    let declaration: ts.Node | undefined;
    try {
      declaration = lowerer.checker.getSymbolAtLocation(node)?.valueDeclaration;
    } catch {
      return null;
    }
    if (
      declaration === undefined ||
      !ts.isVariableDeclaration(declaration) ||
      declaration.initializer === undefined
    )
      return null;
    node = declaration.initializer;
  }
  return null;
}

interface ChildAdditions {
  /** Names JavaScript assigns or defines onto typed children. */
  written: ReadonlySet<string>;
  /** Whether a write or definition uses a key that is not a literal. */
  everyName: boolean;
  /** Whether the program can add properties to children at all. */
  any: boolean;
}

/** What the program's JavaScript adds to children: `child.name = value`
 * writes and defineProperty calls onto values the checker types as a
 * child, in any JavaScript file, and a definition whose target the checker
 * does not resolve: an untyped parameter (`module.exports = (child) => {
 * Reflect.defineProperty(child, ...) }`) holds a child at runtime and
 * nothing types it, and a defineProperty reached through a function value
 * (`const define = Object.defineProperty`) can hold any target. Every one of
 * those definitions names its member in the second argument, so a typed call
 * of that name through the child's box reaches the member it installs. */
function childAdditions(lowerer: Lowerer): ChildAdditions {
  let known = lowerer.childAdditions;
  if (known) return known;
  const written = new Set<string>();
  const files = lowerer.program
    .getImplementationSourceFiles()
    .filter((sf) => !sf.isDeclarationFile && isJsSourceFile(sf));
  // Walking every file maps the types of every write target, which is work
  // (and type-mapping memo state) a program without a child must not pay.
  // The probe is a precondition for the walk alone: it decides nothing. A
  // child can reach any module (`module.exports = (child) => { child.x =
  // ... }`), so once any JavaScript file names child_process every
  // JavaScript file's writes onto children count.
  // A key that is not a literal may name any member, so every member then
  // goes through the child's box.
  const spawns = files.some((sf) => ts.sourceTextIncludes(sf, "child_process"));
  let everyName = false;
  const isChild = (e: ts.Expression): boolean =>
    lowerer.mapTypeOf(lowerer.typeOf(e))?.kind === "child";
  /** Which definition `callee` names, or null: `Object.defineProperty`,
   * `Reflect.defineProperty`, or either defineProperties, possibly through a
   * const alias (`const define = Object.defineProperty`) and chains of
   * them. */
  const definesThrough = (callee: ts.Expression): "defineProperty" | "defineProperties" | null => {
    let node: ts.Expression = callee;
    for (let hops = 0; hops < 8; hops++) {
      if (ts.isPropertyAccessExpression(node)) {
        const owner = node.expression;
        const name = node.name.text;
        if (
          staticObjectOf(lowerer, owner) !== null &&
          (name === "defineProperty" || name === "defineProperties")
        )
          return name;
        return null;
      }
      if (!ts.isIdentifier(node)) return null;
      let declaration: ts.Node | undefined;
      try {
        declaration = lowerer.checker.getSymbolAtLocation(node)?.valueDeclaration;
      } catch {
        return null;
      }
      if (
        declaration === undefined ||
        !ts.isVariableDeclaration(declaration) ||
        declaration.initializer === undefined
      )
        return null;
      node = declaration.initializer;
    }
    return null;
  };
  /** The member a key expression names, when the program fixes it as a
   * literal. A key expression that is anything else, a variable in
   * `child[k] = value` or `defineProperty(child, k, ...)`, may name any
   * member, so every member then goes through the child's box; the
   * variable's own name is not a member name. */
  const key = (k: ts.Expression): void => {
    if (ts.isStringLiteralLike(k) || ts.isNumericLiteral(k)) written.add(k.text);
    else everyName = true;
  };
  /** The members a definition's second argument names: `defineProperty`
   * names one, `defineProperties` the keys of its descriptor object. */
  const definedNames = (
    method: "defineProperty" | "defineProperties",
    second: ts.Expression,
  ): void => {
    if (method === "defineProperty") {
      key(second);
      return;
    }
    if (!ts.isObjectLiteralExpression(second)) {
      everyName = true;
      return;
    }
    for (const prop of second.properties.nodes) {
      const name = prop.name;
      if (
        name !== undefined &&
        (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name))
      )
        written.add(name.text);
      else everyName = true;
    }
  };
  for (const sf of spawns ? files : []) {
    // Iterative: a whole-file walk must not recurse (a 7000-level
    // expression is a named deferred fence, not a stack overflow).
    walkFile(sf, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
        isChild(node.left.expression)
      ) {
        if (ts.isPropertyAccessExpression(node.left)) written.add(node.left.name.text);
        else key(node.left.argumentExpression);
      }
      // `Object.defineProperty(child, "kill", { value })`, its Reflect
      // twin, `Object.defineProperties(child, { kill: ... })`, and the same
      // through a function value.
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const [target, second] = node.arguments.nodes;
        const objectCall =
          ts.isPropertyAccessExpression(callee) &&
          staticObjectOf(lowerer, callee.expression) !== null;
        const mapped = target !== undefined && second !== undefined;
        if (objectCall) {
          const method = callee.name.text;
          // The target is mapped for every Object/Reflect call that passes two
          // arguments, as before: the memo state the walk leaves behind is part
          // of the lowering it produces. Only a definition adds a member.
          const targetType = mapped ? lowerer.mapTypeOf(lowerer.typeOf(target)) : null;
          const defines = method === "defineProperty" || method === "defineProperties";
          if (mapped && targetType?.kind === "child") {
            if (defines) definedNames(method, second);
          } else if (defines && mapped) {
            // A target the checker does not type as a child may still hold
            // one. The name is read the same way, so a typed member call of
            // that name goes through the child's box and reaches whatever the
            // definition installed.
            definedNames(method, second);
          }
        } else if (mapped) {
          // The call reaches the checker through a function value, so the
          // target's type is not read here and may hold a child. The name is
          // read the same way, so a typed member call of that name goes
          // through the child's box and reaches whatever the definition
          // installed.
          const via = definesThrough(callee);
          if (via !== null) definedNames(via, second);
        }
      }
      return true;
    });
  }
  known = { written, everyName, any: written.size > 0 || everyName };
  lowerer.childAdditions = known;
  return known;
}

/** Stdlib classes whose instances are runtime handles with an own-property
 * table (scr_dyn_handle_props.c's HP_TAGS). */
const HANDLE_CLASSES: ReadonlySet<string> = new Set([
  "Date",
  "RegExp",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "FinalizationRegistry",
  "WeakRef",
  "Cipheriv",
  "Decipheriv",
  "DiffieHellman",
  "DiffieHellmanGroup",
  "ECDH",
]);

/** The read-only interfaces the checker gives a handle class's instances,
 * by the class whose handles they type: a `ReadonlyMap` is a Map handle at
 * runtime, so a grant recorded on Map applies to it too. */
const READONLY_HANDLE_ALIASES: ReadonlyMap<string, string> = new Map([
  ["ReadonlyMap", "Map"],
  ["ReadonlySet", "Set"],
]);

/** The grant that opens every member name of a class (the runtime's `*`):
 * a definition whose key the census cannot resolve can name any member. */
const ANY_MEMBER = "*";

/** Object's and Reflect's own-name walks: they read a handle's own
 * properties, whose DiffieHellman entry (verifyError) the class seeds at
 * construction. */
const OWN_NAME_WALKS: ReadonlySet<string> = new Set([
  "keys",
  "values",
  "entries",
  "hasOwn",
  "getOwnPropertyNames",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "ownKeys",
]);

/** Classes whose instances hold own properties from construction: a
 * DiffieHellman answers verifyError as a non-configurable own entry, so a
 * delete of it removes or refuses that entry instead of keeping the
 * ordinary answer a declared method name gets. */
const SEEDED_HANDLE_CLASSES: ReadonlySet<string> = new Set(["DiffieHellman", "DiffieHellmanGroup"]);

/** The handle classes a crypto factory answers (a cipher, a DiffieHellman,
 * an ECDH). Only a program that builds one has a handle an untyped
 * receiver can carry an own property onto: a program that imports
 * node:crypto for its hashes builds none. */
const CRYPTO_HANDLE_CLASSES: ReadonlySet<string> = new Set([
  "Cipheriv",
  "Decipheriv",
  "DiffieHellman",
  "DiffieHellmanGroup",
  "ECDH",
]);

/** Whether a receiver value can be a crypto handle: a type the census cannot
 * see a class in, or one that names a crypto handle class. A Map or Set in a
 * program that builds a DiffieHellman is neither. */
function mayCarryCryptoHandle(lowerer: Lowerer, node: ts.Node): boolean {
  return typeCarriesClass(lowerer, lowerer.typeOf(node), CRYPTO_HANDLE_CLASSES, true);
}

/** Whether a site in the program builds a crypto handle class: the type of
 * the call or `new` that builds it names the class. */
function buildsCryptoHandle(lowerer: Lowerer, files: readonly ts.SourceFile[]): boolean {
  for (const sf of files) {
    let built = false;
    walkFile(sf, (node) => {
      if (
        !built &&
        (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        typeCarriesClass(lowerer, lowerer.typeOf(node), CRYPTO_HANDLE_CLASSES, false)
      )
        built = true;
      return true;
    });
    if (built) return true;
  }
  return false;
}

/** Visits the file's nodes outermost first, iteratively: these censuses
 * walk every body before reachability is known, and a recursively nested
 * expression (a 7000-level chain is a named deferred fence at lowering,
 * not a compiler stack overflow) must not overflow here either. */
function walkFile(sf: ts.SourceFile, visit: (node: ts.Node) => boolean): void {
  const stack: ts.Node[] = [sf];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!visit(node)) return;
    ts.forEachChild(node, (child) => {
      stack.push(child);
    });
  }
}

/** The built-in `Object` or `Reflect` object the expression `expr` names: the
 * global itself, `globalThis.Reflect`, or a const binding of either
 * (`const R = Reflect`), which the census resolves itself because it runs
 * before the lowering that records such an alias. A local declaration that
 * shadows the name names no built-in. */
function staticObjectOf(lowerer: Lowerer, expr: ts.Expression): "Object" | "Reflect" | null {
  let node = withoutParentheses(expr);
  const visited = new Set<ts.Symbol>();
  for (;;) {
    if (isStdlibGlobal(lowerer, node, "Object")) return "Object";
    if (isStdlibGlobal(lowerer, node, "Reflect")) return "Reflect";
    if (!ts.isIdentifier(node)) return null;
    let symbol: ts.Symbol | undefined;
    try {
      symbol = lowerer.checker.getSymbolAtLocation(node);
    } catch {
      return null;
    }
    if (symbol === undefined || visited.has(symbol)) return null;
    visited.add(symbol);
    const declaration = symbol.valueDeclaration;
    if (
      declaration === undefined ||
      !ts.isVariableDeclaration(declaration) ||
      !ts.isVariableDeclarationList(declaration.parent) ||
      (declaration.parent.flags & ts.NodeFlags.Const) === 0 ||
      declaration.initializer === undefined
    )
      return null;
    node = withoutParentheses(declaration.initializer);
  }
}

/** The property access a delete removes a key through (`delete d.k`,
 * `delete d[k]`), with or without parentheses around it, or null. */
function deletedAccess(
  node: ts.DeleteExpression,
): ts.PropertyAccessExpression | ts.ElementAccessExpression | null {
  const target = withoutParentheses(node.expression);
  return ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)
    ? target
    : null;
}

/** The handle class `node`'s checker type names (a union names one only
 * when every constituent is that class), or null. A read-only interface of a
 * class (`ReadonlyMap`) names the class. */
function collectHandleClasses(lowerer: Lowerer, type: ts.Type, names: Set<string>): boolean {
  if (type.flags & ts.TypeFlags.Union)
    return constituentTypes(type).every((t) => collectHandleClasses(lowerer, t, names));
  const sym = type.getAliasSymbol() ?? type.getSymbol();
  if (!sym) return false;
  const symbolName = ts.symbolName(sym);
  const name = READONLY_HANDLE_ALIASES.get(symbolName) ?? symbolName;
  if (!HANDLE_CLASSES.has(name)) return false;
  if (!sym.declarations.some((d) => lowerer.isStdlibFile(ts.getSourceFileOfNode(d)))) return false;
  names.add(name);
  return true;
}

export function handleClassOf(lowerer: Lowerer, node: ts.Node): string | null {
  const names = new Set<string>();
  return collectHandleClasses(lowerer, lowerer.typeOf(node), names) && names.size === 1
    ? [...names][0]!
    : null;
}

function typeCarriesClass(
  lowerer: Lowerer,
  type: ts.Type,
  classes: ReadonlySet<string>,
  opaque: boolean,
): boolean {
  if (
    opaque &&
    (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !== 0
  )
    return true;
  if (type.flags & ts.TypeFlags.Union)
    return constituentTypes(type).some((t) => typeCarriesClass(lowerer, t, classes, opaque));
  const names = new Set<string>();
  if (!collectHandleClasses(lowerer, type, names)) return false;
  for (const name of names) if (classes.has(name)) return true;
  return false;
}

/** Member names a grant never opens (the runtime's deny list,
 * scr_dyn_handle_props.c): a builtin algorithm reads them from the native
 * object (RegExpExec, species, thenables, lastIndex, the RegExp flag
 * getters, Map/Set iteration and size), JSON.stringify looks for toJSON,
 * and the Object.prototype probes have lowerings of their own. The write
 * keeps H1's refusal. */
const DENIED_HANDLE_MEMBERS: ReadonlySet<string> = new Set([
  "constructor",
  "then",
  "exec",
  "lastIndex",
  "flags",
  "global",
  "source",
  "ignoreCase",
  "multiline",
  "dotAll",
  "sticky",
  "unicode",
  "unicodeSets",
  "hasIndices",
  "size",
  "toJSON",
  "hasOwnProperty",
  "propertyIsEnumerable",
  "isPrototypeOf",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

/** Member names a grant never opens for one class, because a builtin
 * algorithm reads them from the native object in a way the wrapper cannot
 * route: Set and Map composition methods read the argument's `has` and
 * `keys` through GetSetRecord, and Date.prototype.toJSON reads
 * `toISOString` from its receiver. A denied grant keeps the H1 refusal. */
const DENIED_HANDLE_MEMBERS_BY_CLASS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Date", new Set(["toISOString"])],
  ["Map", new Set(["has", "keys"])],
  ["Set", new Set(["has", "keys"])],
]);

/** Classes whose implicit conversions reach an own property: the runtime's
 * ToPrimitive path calls the tag's ops, which the wrapper routes to the
 * table. Anywhere else an implicit reader would still read the native
 * object, so the grant is refused rather than diverging silently. */
const GRANTABLE_IMPLICIT_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Date", new Set(["toString", "toLocaleString", "valueOf"])],
  ["RegExp", new Set(["toString", "toLocaleString"])],
]);

/** Whether an own property may shadow member `name` of `cls`. */
function handleMemberGrantable(cls: string, name: string): boolean {
  if (DENIED_HANDLE_MEMBERS.has(name)) return false;
  if (DENIED_HANDLE_MEMBERS_BY_CLASS.get(cls)?.has(name) === true) return false;
  if (name === "toString" || name === "valueOf" || name === "toLocaleString")
    return GRANTABLE_IMPLICIT_MEMBERS.get(cls)?.has(name) ?? false;
  return true;
}

/** A granted name has to survive the grant string's `<Class>:<name>,<name>`
 * encoding, so a name holding one of its separators (or a non-printable
 * character) grants nothing and keeps the refusal. */
function encodableGrantName(name: string): boolean {
  if (name.length === 0) return false;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 0x20 || c > 0x7e || c === 0x2c || c === 0x3b || c === 0x3a) return false;
  }
  return true;
}

/** Calls `visit` for every assignment target inside a destructuring
 * assignment's pattern (`[h.text] = …`, `({ key: h.text } = …)`): a program
 * adds an own property to a handle that way without a direct `h.text = …`
 * statement, and both censuses below must see it. */
function destructuredTargets(
  pattern: ts.Expression,
  visit: (target: ts.PropertyAccessExpression | ts.ElementAccessExpression) => void,
): void {
  let node: ts.Expression = pattern;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements.nodes) {
      if (ts.isOmittedExpression(element)) continue;
      if (ts.isSpreadElement(element)) destructuredTargets(element.expression, visit);
      else destructuredTargets(element, visit);
    }
    return;
  }
  if (ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties.nodes) {
      if (ts.isPropertyAssignment(property)) destructuredTargets(property.initializer, visit);
      else if (ts.isSpreadAssignment(property)) destructuredTargets(property.expression, visit);
    }
    return;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) visit(node);
}

/** What the program's JavaScript adds to handles: per class, the member
 * names it writes or defines (their typed readers and calls reroute through
 * the checked-dynamic box), and whether it adds an own property at all — a
 * name the class does not declare needs no grant. */
interface HandleAdditions {
  readonly grants: ReadonlyMap<string, ReadonlySet<string>>;
  readonly any: boolean;
}

/** The literal name a write or delete target names, or null when the key is
 * computed (which can name any member, so it grants nothing). */
function literalKeyOf(
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): string | null {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  const key = access.argumentExpression;
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : null;
}

/** Whether the program's JavaScript adds own properties to handles: a
 * write or delete of a name the handle class does not declare, a
 * defineProperty/defineProperties/preventExtensions/seal/freeze call on a
 * handle, or a write or definition of a member name the class's own
 * properties may shadow (a grant). TypeScript files never count. */
function handleAdditions(lowerer: Lowerer): HandleAdditions {
  const known = lowerer.handleAdditions;
  if (known) return known;
  const grants = new Map<string, Set<string>>();
  let any = false;
  const sourceFiles = lowerer.program.getImplementationSourceFiles();
  const dynamicFiles = sourceFiles.filter((sf) => !sf.isDeclarationFile);
  const files = dynamicFiles.filter((sf) => isJsSourceFile(sf));
  const cryptoSpecifier = (node: ts.Expression | undefined): boolean =>
    node !== undefined && ts.isStringLiteralLike(node) && /^(node:)?crypto$/.test(node.text);
  const usesCrypto = sourceFiles.some((sf) => {
    let found = false;
    walkFile(sf, (node) => {
      if (found) return false;
      if (ts.isImportDeclaration(node) && cryptoSpecifier(node.moduleSpecifier)) found = true;
      else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments.nodes.length === 1 &&
        cryptoSpecifier(node.arguments.nodes[0])
      )
        found = true;
      return !found;
    });
    return found;
  });
  const integrity = new Set([
    "defineProperty",
    "defineProperties",
    "preventExtensions",
    "seal",
    "freeze",
  ]);
  // A grant for `name` of `cls`: a member name is granted when the class's
  // own properties may shadow it; any other name is an ordinary table entry.
  const grant = (cls: string, name: string): void => {
    if (!encodableGrantName(name)) return;
    let names = grants.get(cls);
    if (!names) grants.set(cls, (names = new Set()));
    names.add(name);
  };
  // A write or delete of `name` on a `cls` handle. A member name counts as
  // an addition only when it may be granted: a denied one keeps H1's
  // ordinary-member lowering and installs no table on its own.
  const record = (cls: string, name: string | null, member: boolean): void => {
    if (name !== null && member && !handleMemberGrantable(cls, name)) return;
    any = true;
    if (name !== null && member) grant(cls, name);
  };
  // A definition of `name` on a `cls` handle: a member name the class's own
  // properties may shadow is granted; a denied one keeps its refusal.
  const definedName = (cls: string, target: ts.Expression, name: string): void => {
    const member = hasDeclaredProperty(lowerer, target, name);
    if (member && handleMemberGrantable(cls, name)) grant(cls, name);
  };
  // `Object.defineProperty(handle, key, …)`'s key, or a computed name of a
  // defineProperties descriptor: the names its value can hold. A literal, or
  // an expression whose type is a union of literals (`const key = "values"`),
  // names those entries; the spelling of a variable key names nothing. Any
  // other key can name any member of a handle instance, so the class opens
  // every member name (`*`): each typed member read and call then goes through
  // the box, and the runtime accepts the definition whatever the key turns out
  // to be. A definition on a built-in object opens nothing (see below).
  const definedKey = (cls: string, target: ts.Expression, key: ts.Expression): void => {
    if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) {
      definedName(cls, target, key.text);
      return;
    }
    const values = literalValues(lowerer.typeOf(key));
    if (values === null) {
      // A definition on a built-in object (`Object.defineProperty(
      // Map.prototype, …)`) installs nothing on the class's instances: the
      // member lives on the prototype, which the builtin-member census
      // answers for (SC1092 at a named write the program reads natively,
      // SC1090 at a chain that may run after a computed one). Opening every
      // member name here would route each instance's read through the
      // handle's box, which answers a member from its own model, and skip
      // that fence, so the prototype's replacement would go unseen.
      if (builtinObjectOf(lowerer, target) === null) grant(cls, ANY_MEMBER);
      return;
    }
    for (const value of values) definedName(cls, target, String(value));
  };
  // A defineProperties descriptor's property name: a static name
  // (`{ values: … }`) is its spelling, and a computed one is a key
  // expression. Any definition on a handle counts as an addition (H1), so
  // the table answers a denied member with its refusal instead of the
  // ordinary path.
  const recordDescriptorName = (cls: string, target: ts.Expression, key: ts.Node): void => {
    if (ts.isComputedPropertyName(key)) definedKey(cls, target, key.expression);
    else if (ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key))
      definedName(cls, target, key.text);
  };
  // A whole-program census visits every body, reached or not, so no
  // statement owns the local-class refusal a type query here may trigger
  // (collectLocalClassForType leaves it reported instead of poisoning the
  // compile).
  lowerer.speculativeTypeQueries(() => {
    const cryptoHandles = usesCrypto && buildsCryptoHandle(lowerer, dynamicFiles);
    for (const sf of files) {
      walkFile(sf, (node) => {
        const removed = ts.isDeleteExpression(node) ? deletedAccess(node) : null;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
          const written = (
            access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
          ): void => {
            const cls = handleClassOf(lowerer, access.expression);
            const name = literalKeyOf(access);
            if (cls)
              record(
                cls,
                name,
                name !== null && hasDeclaredProperty(lowerer, access.expression, name),
              );
          };
          if (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
            written(node.left);
          else destructuredTargets(node.left, written);
        } else if (removed !== null) {
          const cls = handleClassOf(lowerer, removed.expression);
          const name = literalKeyOf(removed);
          // Deleting a name the class declares removes no own property of a
          // handle that has none, and the ordinary delete keeps its answer.
          if (cls && (name === null || !hasDeclaredProperty(lowerer, removed.expression, name)))
            record(cls, name, false);
        } else if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          integrity.has(node.expression.name.text) &&
          staticObjectOf(lowerer, node.expression.expression) !== null
        ) {
          const method = node.expression.name.text;
          const [target, second] = node.arguments.nodes;
          if (!target) return true;
          const cls = handleClassOf(lowerer, target);
          if (!cls) return true;
          if (!second) return true;
          any = true;
          if (method === "defineProperty") definedKey(cls, target, second);
          else if (ts.isObjectLiteralExpression(second)) {
            for (const prop of second.properties.nodes) {
              const nameNode = prop.name;
              if (nameNode !== undefined) recordDescriptorName(cls, target, nameNode);
            }
          }
        }
        return true;
      });
    }
    for (const sf of cryptoHandles ? dynamicFiles : []) {
      walkFile(sf, (node) => {
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
          const written = (
            access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
          ): void => {
            if (handleClassOf(lowerer, access.expression) !== null) return;
            if (mayCarryCryptoHandle(lowerer, access.expression)) any = true;
          };
          if (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
            written(node.left);
          else destructuredTargets(node.left, written);
        } else if (
          ts.isDeleteExpression(node) &&
          (ts.isPropertyAccessExpression(node.expression) ||
            ts.isElementAccessExpression(node.expression))
        ) {
          const target = node.expression.expression;
          if (handleClassOf(lowerer, target) !== null) return true;
          if (mayCarryCryptoHandle(lowerer, target)) any = true;
        } else if (ts.isCallExpression(node)) {
          const operation = builtinStaticOf(lowerer, node.expression);
          const member = operation === null ? null : operation.slice(operation.indexOf(".") + 1);
          if (
            member === null ||
            (member !== "deleteProperty" &&
              member !== "defineProperty" &&
              member !== "defineProperties" &&
              !OWN_NAME_WALKS.has(member))
          )
            return true;
          const receiver = node.arguments.nodes[0];
          if (receiver !== undefined && mayCarryCryptoHandle(lowerer, receiver)) any = true;
        }
        return true;
      });
    }
  });
  const frozen = { grants, any } as HandleAdditions;
  lowerer.handleAdditions = frozen;
  return frozen;
}

/** Whether the program's JavaScript adds own properties to handles. */
export function programAddsHandleProperties(lowerer: Lowerer): boolean {
  return handleAdditions(lowerer).any;
}

/** The value a delete removes a key from: a `delete value.key` or
 * `delete value[key]` receiver, or Reflect.deleteProperty's target.
 * `"reflect"` marks the member itself, whose every call removes a key from
 * its argument, so any target of it may be a handle. */
function deleteTarget(lowerer: Lowerer, node: ts.Node): ts.Expression | "reflect" | null {
  if (ts.isDeleteExpression(node)) {
    const access = deletedAccess(node);
    return access === null ? null : access.expression;
  }
  if (
    (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) ||
    literalKeyOf(node) !== "deleteProperty" ||
    staticObjectOf(lowerer, node.expression) !== "Reflect"
  )
    return null;
  const call = node.parent;
  return ts.isCallExpression(call) && call.expression === node
    ? (call.arguments.nodes[0] ?? "reflect")
    : "reflect";
}

/** Whether a value of this type may be a handle whose own-property table
 * answers a delete: a typed handle, or a checked-dynamic value, which holds
 * one whenever the program put one there. */
function typeMayBeHandle(type: IrType): boolean {
  return type.kind === "dyn" || TYPED_HANDLE_KINDS.has(type.kind);
}

/** Whether the program deletes a key of a handle, or Reflect.deleteProperty
 * reaches a value that may be one at run time. Those programs install the
 * handle property table for its delete hook alone: a handle the program
 * never added a property to still answers every delete Node answers, which
 * needs the table. */
export function programDeletesHandleProperties(lowerer: Lowerer): boolean {
  const known = lowerer.handleDeletes;
  if (known !== undefined) return known;
  let deleting = false;
  lowerer.speculativeTypeQueries(() => {
    for (const sf of lowerer.program.getImplementationSourceFiles()) {
      if (sf.isDeclarationFile) continue;
      walkFile(sf, (node) => {
        const target = deleteTarget(lowerer, node);
        const type =
          target === null || target === "reflect"
            ? null
            : lowerer.mapTypeOf(lowerer.typeOf(target));
        if (target === "reflect" || (type !== null && typeMayBeHandle(type))) deleting = true;
        return !deleting;
      });
    }
  });
  lowerer.handleDeletes = deleting;
  return deleting;
}

/** The member names the program's own writes and definitions add, and
 * whether one of them is computed, which can name any member. */
interface FetchAdditions {
  readonly written: ReadonlySet<string>;
  readonly everyName: boolean;
}

/** The own properties the program's sources can add to a fetch handle. A
 * fetch Request, Response or Headers value is checked-dynamic in both
 * tiers, so a write onto one names no handle class for the census above to
 * see, and the fetch classes take every name without a grant
 * (scr_dyn_handle_props.c): any write or definition in the program can have
 * landed on one, whatever the tier and whatever the receiver's declared
 * type. */
function fetchAdditions(lowerer: Lowerer): FetchAdditions {
  const known = lowerer.fetchAdditions;
  if (known) return known;
  const written = new Set<string>();
  let everyName = false;
  // A member a key expression names: a static property access or a
  // string-literal key names one, and anything else can name any member.
  const named = (key: ts.Expression): void => {
    if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) written.add(key.text);
    else everyName = true;
  };
  const target = (access: ts.PropertyAccessExpression | ts.ElementAccessExpression): void => {
    if (ts.isPropertyAccessExpression(access)) written.add(access.name.text);
    else named(access.argumentExpression);
  };
  // The members a source of properties names: an object literal names its
  // keys, and any other value can hold a name the walk cannot read.
  const propertiesOf = (value: ts.Expression): void => {
    if (!ts.isObjectLiteralExpression(value)) {
      everyName = true;
      return;
    }
    for (const property of value.properties.nodes) {
      const key = property.name;
      if (
        key !== undefined &&
        (ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key))
      )
        written.add(key.text);
      else everyName = true;
    }
  };
  const memberNamed = (name: string): boolean =>
    name === "defineProperty" || name === "defineProperties" || name === "assign";
  const calls = (node: ts.CallExpression): void => {
    const callee = node.expression;
    if (
      !ts.isPropertyAccessExpression(callee) ||
      !memberNamed(callee.name.text) ||
      staticObjectOf(lowerer, callee.expression) === null
    )
      return;
    const [first, second, ...rest] = node.arguments.nodes;
    switch (callee.name.text) {
      case "defineProperty":
        if (first !== undefined && second !== undefined) named(second);
        break;
      case "defineProperties":
        if (first !== undefined && second !== undefined) propertiesOf(second);
        break;
      case "assign":
        // The target is not an addition; every source is.
        if (first !== undefined)
          for (const value of [second, ...rest]) if (value) propertiesOf(value);
        break;
    }
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    walkFile(sf, (node) => {
      const removed = ts.isDeleteExpression(node) ? deletedAccess(node) : null;
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        if (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
          target(node.left);
        else destructuredTargets(node.left, target);
      } else if (removed !== null) {
        target(removed);
      } else if (ts.isCallExpression(node)) {
        calls(node);
      }
      return true;
    });
  }
  const frozen = { written, everyName } as FetchAdditions;
  lowerer.fetchAdditions = frozen;
  return frozen;
}

/** Whether the program can add an own property named `member` to a fetch
 * handle, so a static body read of that member would answer the native
 * method where Node answers the own property. A call whose member this
 * answers keeps the checked-dynamic dispatch of lower-stdlib.ts, which asks
 * the handle's table first. */
export function fetchMemberMayBeOwn(lowerer: Lowerer, member: string): boolean {
  const additions = fetchAdditions(lowerer);
  return additions.everyName || additions.written.has(member);
}

/** Whether the program's JavaScript writes or defines member `name` of the
 * handle class `receiver` names, so its typed readers and calls reroute
 * through the checked-dynamic box. */
function memberGranted(lowerer: Lowerer, receiver: ts.Expression, name: string): boolean {
  const additions = handleAdditions(lowerer);
  if (additions.grants.size === 0) return false;
  const cls = handleClassOf(lowerer, receiver);
  return cls !== null && classMemberGranted(additions, cls, name);
}

/** Whether the census granted member `name` of `cls`: by name, or through a
 * definition whose key can name any member (`*`), which opens every name a
 * grant may open. */
function classMemberGranted(additions: HandleAdditions, cls: string, name: string): boolean {
  const names = additions.grants.get(cls);
  if (names === undefined) return false;
  if (names.has(name)) return true;
  return names.has(ANY_MEMBER) && handleMemberGrantable(cls, name);
}

/** The nodes the own-property census above reads the type of: every
 * JavaScript write receiver, delete target and integrity-call target, plus
 * the expression chain `Lowerer.typeOf` walks for a property-access
 * receiver. `Lowerer.emitReachable` batches their types ahead of
 * collection so the census makes no per-node checker request inside a
 * deferred body. */
export function handlePropertyScanRoots(
  lowerer: Lowerer,
  sourceFiles: readonly ts.SourceFile[],
): ts.Node[] {
  const roots: ts.Node[] = [];
  const receiver = (e: ts.Expression): void => {
    for (let n: ts.Expression = e; ;) {
      roots.push(n);
      if (
        ts.isPropertyAccessExpression(n) ||
        ts.isElementAccessExpression(n) ||
        ts.isParenthesizedExpression(n) ||
        ts.isNonNullExpression(n) ||
        ts.isAsExpression(n)
      )
        n = n.expression;
      else return;
    }
  };
  for (const sf of sourceFiles) {
    if (sf.isDeclarationFile || !isJsSourceFile(sf)) continue;
    walkFile(sf, (node) => {
      const removed = ts.isDeleteExpression(node) ? deletedAccess(node) : null;
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        if (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
          receiver(node.left.expression);
        else destructuredTargets(node.left, (access) => receiver(access.expression));
      } else if (removed !== null) receiver(removed.expression);
      else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        (node.expression.name.text === "defineProperty" ||
          node.expression.name.text === "defineProperties" ||
          node.expression.name.text === "preventExtensions" ||
          node.expression.name.text === "seal" ||
          node.expression.name.text === "freeze") &&
        staticObjectOf(lowerer, node.expression.expression) !== null &&
        node.arguments.nodes[0] !== undefined
      ) {
        receiver(node.arguments.nodes[0]);
        // A defineProperty key that is not a literal: the census reads its
        // type for the names it can hold.
        const key = node.arguments.nodes[1];
        if (node.expression.name.text === "defineProperty" && key !== undefined) roots.push(key);
        else if (
          node.expression.name.text === "defineProperties" &&
          key !== undefined &&
          ts.isObjectLiteralExpression(key)
        )
          for (const prop of key.properties.nodes)
            if (prop.name !== undefined && ts.isComputedPropertyName(prop.name))
              roots.push(prop.name.expression);
      }
      return true;
    });
  }
  return roots;
}

/** The typed handle kinds a JavaScript program can hold (Date, ArrayBuffer,
 * WeakMap, WeakSet, FinalizationRegistry and WeakRef are already
 * checked-dynamic values there). */
export const TYPED_HANDLE_KINDS: ReadonlySet<string> = new Set(["date", "regex", "map", "set"]);

/** Whether the program has a JavaScript implementation file: only such a
 * program can add own properties to a handle, so every other program keeps
 * its typed handle lowerings untouched. */
function programHasJsSource(lowerer: Lowerer): boolean {
  let known = lowerer.handleJsSources;
  if (known === undefined) {
    known = lowerer.program
      .getImplementationSourceFiles()
      .some((sf) => !sf.isDeclarationFile && isJsSourceFile(sf));
    lowerer.handleJsSources = known;
  }
  return known;
}

/** A typed handle receiver of a program that adds properties to handles,
 * boxed into its checked-dynamic value; null otherwise. A program without a
 * JavaScript file never adds one, so its typed reads and writes stay typed. */
export function boxedHandleReceiver(lowerer: Lowerer, recv: IrExpr | null): IrExpr | null {
  if (!recv || !TYPED_HANDLE_KINDS.has(recv.type.kind)) return null;
  if (!programHasJsSource(lowerer) || !programAddsHandleProperties(lowerer)) return null;
  return lowerer.coerceToExpected(recv, DYN);
}

/** A typed handle receiver whose key the program deletes, boxed the same way
 * even when it adds no own property: the table answers the delete, and its
 * absence from it is the ordinary answer Node gives. */
export function boxedHandleDeleteReceiver(lowerer: Lowerer, recv: IrExpr | null): IrExpr | null {
  if (!recv || !TYPED_HANDLE_KINDS.has(recv.type.kind)) return null;
  if (!programDeletesHandleProperties(lowerer)) return boxedHandleReceiver(lowerer, recv);
  return lowerer.coerceToExpected(recv, DYN);
}

/** `m.label = 1` in a JavaScript file over a typed handle: the write lands
 * in the handle's property table through its checked-dynamic box. */
export function lowerHandlePropertyWrite(
  lowerer: Lowerer,
  recv: IrExpr,
  key: IrExpr,
  value: ts.Expression,
  loc: SrcLoc,
): IrStmt {
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: key.type.kind === "string" ? "dyn.keySet" : "dyn.keySetComputed",
      args: [recv, key, lowerer.lowerExprExpecting(value, DYN)],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `m.label` as a value over a typed handle in a JavaScript file of a
 * program that adds properties to handles, and `d.getTime` when the program
 * shadows that member: the box answers its own property first. */
export function lowerHandlePropertyRead(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  recv: IrExpr,
): IrExpr | null {
  if (access.questionDotToken) return null;
  // A typed handle receiver only: the grant query below is a whole-program
  // census, and every other receiver reads its member statically.
  if (!TYPED_HANDLE_KINDS.has(recv.type.kind)) return null;
  const name = access.name.text;
  const declared = hasDeclaredProperty(lowerer, access.expression, name);
  // A member name keeps its typed read unless the program's JavaScript
  // writes or defines it onto the handle.
  if (declared && !memberGranted(lowerer, access.expression, name)) return null;
  const boxed = boxedHandleReceiver(lowerer, recv);
  if (!boxed) return null;
  const loc = locOf(access);
  return {
    kind: "dynKeyGet",
    value: boxed,
    key: { kind: "strLit", value: name, type: STRING, loc },
    type: DYN,
    loc,
  };
}

/** `d.getTime()` (or `d["getTime"]()`) over a handle in a JavaScript file that
 * shadows the member: the call of the handle's own property. A Date in
 * JavaScript is already a checked-dynamic value, so its receiver is called as
 * it is; a typed handle receiver calls through its box. */
export function lowerHandleMemberCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  elementName?: string,
): IrExpr | null {
  if (call.questionDotToken) return null;
  // `d?.getTime()`: the chain lowering re-dispatches a member call whose
  // receiver it proved never nullish with the member marked handled, and
  // then the guard cannot short-circuit: the step is the plain call.
  if (access.questionDotToken && !lowerer.chainHandled.has(access)) return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  // Only a program with a JavaScript file can shadow a member; every other
  // program's call stays with its typed lowering.
  if (!programHasJsSource(lowerer)) return null;
  // A receiver whose checker type names a handle class: the cheap test that
  // keeps the whole-program census below out of every other call. The typed
  // Date call lowering would otherwise claim a shadowed member.
  if (handleClassOf(lowerer, access.expression) === null) return null;
  const name = ts.isPropertyAccessExpression(access) ? access.name.text : elementName;
  if (name === undefined) return null;
  if (!memberGranted(lowerer, access.expression, name)) return null;
  const recv = tryLowerExpression(lowerer, access.expression);
  if (!recv) return null;
  const boxed =
    boxedHandleReceiver(lowerer, recv) ??
    (recv.type.kind === "dyn" && programAddsHandleProperties(lowerer) ? recv : null);
  if (!boxed) return null;
  const loc = locOf(call);
  return {
    kind: "dynInvoke",
    recv: boxed,
    method: name,
    calleeName: ts.getTextOfNode(access),
    args: call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    type: DYN,
    loc,
  };
}

/** Whether `access` names a member the program's JavaScript shadows on a
 * handle (`d?.getTime` in `d?.getTime()`). The optional-chain lowering
 * consults it before it guards a member call whose receiver it proved never
 * nullish: the guarded step is then the plain shadowed call. */
export function shadowedHandleMember(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): boolean {
  if (!programHasJsSource(lowerer)) return false;
  if (handleClassOf(lowerer, access.expression) === null) return false;
  const name = ts.isPropertyAccessExpression(access) ? access.name.text : literalKeyOf(access);
  return name !== null && memberGranted(lowerer, access.expression, name);
}

/** Whether the program's JavaScript writes or defines `name` onto a handle
 * of the receiver's class: a typed read, write, call or delete of the member
 * then goes through the checked-dynamic box. */
export function handleMemberGranted(
  lowerer: Lowerer,
  receiver: ts.Expression,
  name: string,
): boolean {
  return programHasJsSource(lowerer) && memberGranted(lowerer, receiver, name);
}

/** Whether the program's JavaScript may have given a handle of `cls` its own
 * `name` member. The class-level form of `handleMemberGranted`, for a
 * decision that knows the collection's kind from IR rather than from a
 * source expression (the iterator slot adapter's native cursor). */
export function collectionMemberGranted(
  lowerer: Lowerer,
  cls: "Map" | "Set",
  name: string,
): boolean {
  if (!programHasJsSource(lowerer)) return false;
  return classMemberGranted(handleAdditions(lowerer), cls, name);
}

/** Whether `access` reads a member the program's JavaScript may have given
 * the collection handle it reads from (a Map or a Set, the two classes whose
 * iteration members a fast path walks natively). Those folds read the native
 * collection through the iteration primitives and never look the member up,
 * so a granted receiver keeps the ordinary lowering, which dispatches the
 * member through the handle's box and runs the program's own member. A name
 * a grant never opens (Map and Set `has` and `keys`) keeps its loud refusal
 * at the write instead. */
export function shadowedCollectionMember(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): boolean {
  if (access.questionDotToken) return false;
  const name = ts.isPropertyAccessExpression(access) ? access.name.text : literalKeyOf(access);
  return name !== null && handleMemberGranted(lowerer, access.expression, name);
}

/** Refuses a typed implicit conversion of a handle whose class the program's
 * JavaScript granted the method the conversion would read: Node's
 * ToPrimitive reads the own property, which the typed lowering cannot see. */
export function refuseShadowedImplicitReader(
  lowerer: Lowerer,
  node: ts.Node,
  type: IrType,
  name: string,
  operation: string,
): void {
  const cls = type.kind === "date" ? "Date" : type.kind === "regex" ? "RegExp" : null;
  if (!cls || !programHasJsSource(lowerer)) return;
  if (!classMemberGranted(handleAdditions(lowerer), cls, name)) return;
  lowerer.unsupported(
    "SC1090",
    node,
    `${operation} of a ${cls} whose ${name} the program replaces (read the property itself, or delete it first)`,
  );
}

/** Whether the checker declares `name` as a property of `receiver`'s type.
 * A member name (H2's territory) keeps its own lowering or fence; only an
 * undeclared name can be a property table entry. */
function hasDeclaredProperty(lowerer: Lowerer, receiver: ts.Expression, name: string): boolean {
  return !!lowerer.checker.getPropertyOfType(lowerer.typeOf(receiver), name);
}

/** The typed child a JavaScript member access reads from, when the member
 * is one the program may have added to it. `untyped` is the last resort
 * when no typed lowering claimed the access (a receiver the checker does
 * not type as a child, such as an untyped parameter the call site
 * instantiated with one, or a member without a typed lowering): every
 * member goes through the child's box. */
function childReceiverOf(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  untyped: boolean,
): IrExpr | null {
  if (access.questionDotToken || !isJsSourceFile(ts.getSourceFileOfNode(access))) return null;
  const additions = childAdditions(lowerer);
  const typed = lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind === "child";
  if (!untyped && (!typed || !additions.any)) return null;
  const name = access.name.text;
  if (!untyped && CHILD_MEMBERS.has(name) && !additions.everyName && !additions.written.has(name))
    return null;
  const recv = tryLowerExpression(lowerer, access.expression);
  if (recv?.type.kind !== "child") return null;
  if (additions.any) lowerer.writesOntoChildren = true;
  return recv;
}

/** `child.name(...)` in JavaScript for a name the program adds to children
 * (execa's `spawned.then(...)`, its replaced `spawned.kill(...)`), or on an
 * untyped receiver holding a child (`untyped`): a member call on the
 * child's checked-dynamic box. */
export function lowerChildPropertyCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  untyped = false,
): IrExpr | null {
  if (call.questionDotToken || call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const child = childReceiverOf(lowerer, access, untyped);
  // `spawned.stdin.on(...)` over an untyped child: the member read off
  // the child's box, then the call on that value.
  const recv: IrExpr | null = child
    ? lowerer.coerceToExpected(child, DYN)
    : untyped && ts.isPropertyAccessExpression(access.expression)
      ? lowerChildPropertyRead(lowerer, access.expression)
      : null;
  if (!recv) return null;
  const loc = locOf(call);
  return {
    kind: "dynInvoke",
    recv,
    method: access.name.text,
    calleeName: ts.getTextOfNode(access),
    args: call.arguments.nodes.map((arg, i) =>
      i === 1 && dataListenerOfEncodedStream(lowerer, call, access)
        ? lowerer.coerceToExpected(lowerUntypedChunkListener(lowerer, arg), DYN)
        : lowerer.lowerExprExpecting(arg, DYN),
    ),
    type: DYN,
    loc,
  };
}

const LISTENER_METHODS: ReadonlySet<string> = new Set([
  "on",
  "once",
  "addListener",
  "prependListener",
  "prependOnceListener",
]);

/** `stream.on("data", (chunk) => ...)` with an unannotated chunk, on a
 * stream the program calls `setEncoding` on. The declarations type the
 * chunk as a Buffer, but after `setEncoding` Node passes strings. */
function dataListenerOfEncodedStream(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): boolean {
  const [event, listener] = call.arguments.nodes;
  if (!LISTENER_METHODS.has(access.name.text) || event === undefined || listener === undefined)
    return false;
  if (!ts.isStringLiteralLike(event) || event.text !== "data") return false;
  if (!ts.isArrowFunction(listener) && !ts.isFunctionExpression(listener)) return false;
  const chunk = listener.parameters.nodes[0];
  if (chunk === undefined || chunk.type !== undefined || !ts.isIdentifier(chunk.name)) return false;
  return childStreamSetsEncoding(lowerer, access.expression);
}

/** The listener with its chunk parameter bound as a checked-dynamic value,
 * which holds a string or a Buffer as Node passes it. */
function lowerUntypedChunkListener(lowerer: Lowerer, listener: ts.Expression): IrExpr {
  const fn = listener as ts.ArrowFunction | ts.FunctionExpression;
  const symbol = lowerer.checker.getSymbolAtLocation(fn.parameters.nodes[0]!.name);
  return symbol ? lowerWithCheckedParams(lowerer, listener, [symbol]) : lowerer.lowerExpr(listener);
}

/** `child.name` in JavaScript over an untyped receiver holding a child, or
 * for a name the program adds to children. */
export function lowerChildPropertyRead(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const recv = childReceiverOf(lowerer, access, true) ?? childReceiverOf(lowerer, access, false);
  if (!recv) return null;
  const loc = locOf(access);
  return {
    kind: "dynKeyGet",
    value: lowerer.coerceToExpected(recv, DYN),
    key: { kind: "strLit", value: access.name.text, type: STRING, loc },
    type: DYN,
    loc,
  };
}

/** `await child` in JavaScript in a program that adds properties to
 * children: the child may be a thenable (execa's mixin). */
export function awaitsChildThenable(lowerer: Lowerer, node: ts.Node, value: IrExpr): boolean {
  if (
    value.type.kind !== "child" ||
    !isJsSourceFile(ts.getSourceFileOfNode(node)) ||
    !childAdditions(lowerer).any
  )
    return false;
  lowerer.writesOntoChildren = true;
  return true;
}

const RENAMES: ReadonlyMap<IrLibFn, IrLibFn> = new Map<IrLibFn, IrLibFn>([
  ["dyn.defineProperty", "child.propsDefine"],
  ["dyn.getOwnPropertyDescriptor", "child.propsDescriptor"],
  ["dyn.promiseResolve", "child.propsResolve"],
  ["child.onDyn", "child.propsOnDyn"],
]);

/** The member-name grants `<Class>:<name>,<name>;<Class>:…` the program's
 * JavaScript produced, sorted for a deterministic IR; null without grants. */
function grantString(lowerer: Lowerer): string | null {
  const grants = handleAdditions(lowerer).grants;
  const parts: string[] = [];
  for (const cls of [...grants.keys()].sort()) {
    const names = [...grants.get(cls)!].sort();
    if (names.length > 0) parts.push(`${cls}:${names.join(",")}`);
  }
  return parts.length > 0 ? parts.join(";") : null;
}

/** The childProcess fact over the final functions, before the module's type
 * tables are assembled. This is the same fact the emitter reads to link and
 * install scr_child.c (moduleUsesChildProcess over the same function
 * bodies): a child value can only be boxed from a body, so a type table
 * that no body boxes a value in adds no child wrapper either. */
function functionsUseChildProcess(functions: IrFunction[]): boolean {
  return moduleUsesChildProcess({
    irVersion: 17,
    sourceFile: "",
    functions,
    entry: ENTRY_NAME,
  });
}

/** The fetch fact over the final functions, before the module's type tables
 * are assembled. A fetch Request, Response or Headers value is checked-dynamic
 * in both tiers, so a write onto one is an ordinary dynamic write that names
 * no handle class: the handle census cannot see it, and a program that uses
 * fetch installs the table for the classes it can reach. */
function functionsUseFetch(functions: IrFunction[]): boolean {
  // The one signal moduleUsesFetch reads for fetch is a libCall whose name
  // starts with "fetch.", so the walk stops at the first one. The generated
  // class helpers (`%dyn.class.*`) hold the compiler's own property and
  // reflection code, never a program call.
  let found = false;
  const expr = (node: IrExpr): boolean => {
    if (node.kind === "libCall" && node.fn.startsWith("fetch.")) found = true;
    return !found;
  };
  const stmt = (): boolean => !found;
  for (const fn of functions) {
    if (fn.name.startsWith("%dyn.class.")) continue;
    for (const statement of fn.body) {
      everyStmt(statement, { expr, stmt });
      if (found) return true;
    }
  }
  return false;
}

/** Switches a program that can add properties to handles onto the
 * property-table entries (in place), installs the table in %main (a program
 * that only deletes a handle's key installs it for the delete hook alone),
 * hands the runtime the member names the program shadows, and guards the
 * graph walkers of every program that installs the table. */
export function applyHandleProperties(
  lowerer: Lowerer,
  functions: IrFunction[],
  census: FunctionCensus,
): void {
  // The install asks the runtime for the child wrapper, whose ops scr_child.c
  // installs. That unit links from the module's childProcess fact — the same
  // fact the emitter reads — so a request for the wrapper is gated on it.
  // The census answers the other half: whether the program adds properties
  // to children at all (a spawn program that never does installs nothing).
  const child =
    (lowerer.writesOntoChildren || childAdditions(lowerer).any) &&
    functionsUseChildProcess(functions);
  // A fetch value's expando writes are untyped, so the census above cannot
  // see them: any program that uses fetch asks for the table.
  const handle = programAddsHandleProperties(lowerer) || functionsUseFetch(functions);
  const installed = handle || programDeletesHandleProperties(lowerer);
  if (!child && !installed) return;
  const renames = new Map<IrLibFn, IrLibFn>(child ? RENAMES : []);
  // Object.defineProperties reads every descriptor before defining any, a
  // rule only the table-aware entry point keeps.
  if (handle) renames.set("dyn.defineProps", "handle.propsDefineProps");
  // A node the IR shares at several places is renamed once.
  const calls = new Set<IrExpr & { kind: "libCall" }>();
  for (const fn of functions) {
    let renamed = false;
    const visitor = {
      expr: (e: IrExpr): boolean => {
        if (e.kind === "libCall" && renames.has(e.fn)) {
          calls.add(e);
          renamed = true;
        }
        return true;
      },
      stmt: (): boolean => true,
    };
    for (const s of fn.body) everyStmt(s, visitor);
    // The rename below changes a libCall's entry point inside a statement
    // list that stays the same array.
    if (renamed) census.forget(fn);
  }
  for (const call of calls) (call as { fn: IrLibFn }).fn = renames.get(call.fn)!;
  const main = functions.find((fn) => fn.name === ENTRY_NAME);
  if (main) {
    const loc = main.loc;
    const grants = grantString(lowerer);
    const prologue: IrStmt[] = [];
    if (grants) {
      prologue.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "handle.propsGrant",
          args: [{ kind: "strLit", value: grants, type: STRING, loc }],
          type: VOID,
          loc,
        },
        loc,
      });
    }
    prologue.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "handle.propsInstall",
        args: [{ kind: "numLit", value: child ? 1 : 0, type: F64, loc }],
        type: VOID,
        loc,
      },
      loc,
    });
    main.body.unshift(...prologue);
  }
  guardHandleConsumers(lowerer, functions);
}

/** Whether a type holds a typed handle anywhere the dyn copy of the value
 * walks: itself, an array element, a record field, a union arm, a promise
 * payload or a collection element. */
function containsHandleKind(lowerer: Lowerer, type: IrType): boolean {
  const seen = new Set<string>();
  const visit = (t: IrType): boolean => {
    switch (t.kind) {
      case "date":
      case "regex":
      case "map":
      case "set":
        return true;
      case "array":
        return visit(t.elem);
      case "promise":
        return visit(t.inner);
      case "record":
        return (lowerer.shapes.get(t.shapeId)?.fields ?? []).some((f) => visit(f.type));
      case "union": {
        if (seen.has(t.unionId)) return false;
        seen.add(t.unionId);
        return (lowerer.unions.get(t.unionId)?.arms ?? []).some(visit);
      }
      default:
        return false;
    }
  };
  return visit(type);
}

/** The graph walkers that cannot print or compare a handle's own properties
 * refuse a value whose graph holds one: a dynamic argument passes through
 * handle.propsGuard, and a typed argument keeps its typed lowering with a
 * handle.propsCheck on a copy of the value first. */
function guardHandleConsumers(lowerer: Lowerer, functions: IrFunction[]): void {
  for (const fn of functions) {
    const guarded = (arg: IrExpr, fnName: string): IrExpr => {
      if (arg.type.kind === "dyn" || (arg.type.kind === "array" && arg.type.elem.kind === "dyn")) {
        return {
          kind: "libCall",
          fn: arg.type.kind === "dyn" ? "handle.propsGuard" : "handle.propsGuardList",
          args: [arg, { kind: "strLit", value: consumerName(fnName), type: STRING, loc: arg.loc }],
          type: arg.type,
          loc: arg.loc,
        };
      }
      if (!containsHandleKind(lowerer, arg.type)) return arg;
      const id = `%handleCheck.${fn.locals.length}`;
      fn.locals.push({ id, name: id, type: arg.type, mutable: false });
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: id, init: arg, loc: arg.loc },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "handle.propsCheck",
              args: [
                {
                  kind: "dynFrom",
                  value: { kind: "varRef", localId: id, type: arg.type, loc: arg.loc },
                  type: DYN,
                  loc: arg.loc,
                },
                { kind: "strLit", value: consumerName(fnName), type: STRING, loc: arg.loc },
              ],
              type: VOID,
              loc: arg.loc,
            },
            loc: arg.loc,
          },
        ],
        result: { kind: "varRef", localId: id, type: arg.type, loc: arg.loc },
        type: arg.type,
        loc: arg.loc,
      };
    };
    fn.body = transformStmtList(fn.body, {
      expr: (expr) => {
        if (expr.kind === "libCall" && GUARDED_CONSUMERS.has(expr.fn))
          return { ...expr, args: expr.args.map((arg) => guarded(arg, expr.fn)) };
        if (
          expr.kind === "intrinsic" &&
          (expr.name === "console.log" ||
            expr.name === "console.error" ||
            expr.name === "console.trace")
        )
          return { ...expr, args: expr.args.map((arg) => guarded(arg, expr.name)) };
        return expr;
      },
      stmt: (stmt) => stmt,
    });
  }
}
