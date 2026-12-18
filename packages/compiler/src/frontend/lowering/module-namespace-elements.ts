import { dynUndefinedExpr, strLit, varRef } from "../../ir/build.js";
import { arrayOf, funcOf } from "../../ir/ir.js";
import * as ts from "../ts7/adapter.js";
import {
  BOOL,
  DYN,
  STRING,
  SYMBOL_T,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { canonicalBuiltinModule, isCjsJsFile, locOf } from "../program.js";
import { cjsExportValueByName, cjsTableExportNamesInOrder } from "./cjs-inline-require.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import { newFnCtx, PoisonError, type Lowerer } from "./lowerer.js";
import { builtinModuleMemberNames } from "./surfaces.js";
import { BUILTIN_MODULE_MEMBERS } from "./builtin-module-members.generated.js";
import { funcTypeFromParamShapes } from "./call-signatures.js";
import { argumentCountValue } from "./argument-counts.js";
import { nsReceiverEvaluates } from "./lower-namespaces.js";

/** Computed namespace reads select live exports instead of copying a
 * namespace into a registry snapshot. Constructor registries may contain
 * unrelated classes with different native signatures. */
export function lowerModuleNamespaceElement(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
): IrExpr | null {
  const type = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (type?.kind !== "moduleNs") return null;
  // A builtin namespace with a module object (`path[platform]`): the keyed
  // read of that object.
  if (type.moduleId.startsWith("builtin:")) {
    const receiver = lowerer.coerceToExpected(lowerer.lowerExpr(expr.expression), DYN);
    if (receiver.type.kind !== "dyn") return null;
    const key = lowerer.lowerExpr(expr.argumentExpression);
    return {
      kind: "dynKeyGet",
      key: key.type.kind === "string" ? key : lowerer.coerceInto(expr.argumentExpression, key, DYN),
      value: receiver,
      type: DYN,
      loc: locOf(expr),
    };
  }
  const loc = locOf(expr);
  const name = moduleNamespaceDispatch(lowerer, type, expr, loc);
  if (name === null) return null;
  const receiver = lowerer.lowerExpr(expr.expression);
  const key = lowerer.lowerExpr(expr.argumentExpression);
  const text: IrExpr =
    key.type.kind === "string"
      ? key
      : {
          kind: "libCall",
          fn: "dyn.toStringCoerce",
          args: [lowerer.coerceInto(expr.argumentExpression, key, DYN)],
          type: STRING,
          loc,
        };
  return { kind: "call", callee: name, args: [receiver, text], type: DYN, loc };
}

/** The interned `%module.element:<id>(namespace, key)` dispatcher over a
 * program module's runtime value exports: each export's live binding,
 * keyed by its name. Null when the module has no source in the program. */
function moduleNamespaceDispatch(
  lowerer: Lowerer,
  type: IrType & { kind: "moduleNs" },
  blame: ts.Node,
  loc: SrcLoc,
): string | null {
  const source = lowerer.sourceFileOfModuleNamespace(type);
  if (!source) return null;
  const name = `%module.element:${type.moduleId}`;
  if (lowerer.liftedFnNamed(name) !== undefined) return name;
  const context = newFnCtx(false, null, null, DYN);
  const previousClass = lowerer.currentClass;
  lowerer.currentClass = null;
  lowerer.fnStack.push(context);
  try {
    const body: IrStmt[] = [];
    const symbol = lowerer.checker.getSymbolAtLocation(source);
    const runtimeNames = lowerer.runtimeExportNames(source);
    for (const exported of symbol ? lowerer.checker.getExportsOfModule(symbol) : []) {
      const key = ts.symbolName(exported);
      // A name a type-only export forwards has no runtime binding.
      if (!runtimeNames.has(key)) continue;
      const target =
        exported.flags & ts.SymbolFlags.Alias
          ? lowerer.checker.getAliasedSymbol(exported)
          : exported;
      if (!(target.flags & ts.SymbolFlags.Value)) continue;
      const declaration = target.valueDeclaration;
      const identifier = declaration?.name as ts.Node | undefined;
      let value: IrExpr;
      if (identifier !== undefined && ts.isIdentifier(identifier)) {
        value = lowerer.lowerExprExpecting(identifier, DYN);
      } else {
        // An export with no binding identifier (an unnamed default): the
        // module's registered global of that export symbol holds the value,
        // which is what a default import reads.
        const global = lowerer.globalsBySymbol.get(target) ?? lowerer.globalsBySymbol.get(exported);
        if (global !== undefined) {
          value = lowerer.coerceToExpected(
            { kind: "varRef", localId: global.id, type: global.type, loc },
            DYN,
          );
        } else {
          // An unnamed FUNCTION default has no binding to read: its collected
          // signature interns the zero-capture closure a default import reads.
          const sig = lowerer.fnSigsBySymbol.get(target) ?? lowerer.fnSigsBySymbol.get(exported);
          if (sig !== undefined) {
            lowerer.noteEdge(sig.name);
            value = lowerer.coerceToExpected(
              {
                kind: "closure",
                fnName: sig.name,
                captures: [],
                type: funcTypeFromParamShapes(sig.params, sig.returnType),
                loc,
              },
              DYN,
            );
          } else {
            // An unnamed CLASS default (`export default class { ... }`) has
            // neither a global nor a signature: the class object registered
            // for its declaration is the value, as the dotted read answers.
            const info = lowerer.classBySymbol.get(target) ?? lowerer.classBySymbol.get(exported);
            if (info === undefined) continue;
            value = lowerer.coerceToExpected(lowerer.classValueRef(info, blame), DYN);
          }
        }
      }
      body.push({
        kind: "if",
        cond: {
          kind: "strEq",
          negated: false,
          left: varRef("key", STRING, loc),
          right: strLit(key, loc),
          type: { kind: "bool" },
          loc,
        },
        then: [{ kind: "return", value, loc }],
        else_: null,
        loc,
      });
    }
    body.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
    const fn: IrFunction = {
      name,
      params: [
        { localId: "namespace", name: "namespace", type },
        { localId: "key", name: "key", type: STRING },
      ],
      returnType: DYN,
      locals: [
        { id: "namespace", name: "namespace", type, mutable: false },
        { id: "key", name: "key", type: STRING, mutable: false },
        ...context.locals,
      ],
      body,
      loc,
    };
    lowerer.liftedFns.push(fn);
  } finally {
    lowerer.fnStack.pop();
    lowerer.currentClass = previousClass;
  }
  return name;
}

/** A DOTTED read of a module namespace VALUE
 * (`(await import("./m.mjs")).default`): the dispatch the computed read
 * uses, with the member name as its key. The receiver evaluates first (a
 * dynamic import loads the module), then the export's live binding is
 * read. Null for builtin namespaces and non-module receivers. */
export function lowerModuleNamespaceProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken !== undefined || !ts.isIdentifier(expr.name)) return null;
  // Only a receiver that EVALUATES (a dynamic import): a bound namespace
  // keeps its identifier-resolution paths (live bindings, snapshots).
  if (!nsReceiverEvaluates(expr.expression)) return null;
  const type = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (type?.kind !== "moduleNs" || type.moduleId.startsWith("builtin:")) return null;
  const loc = locOf(expr);
  const name = moduleNamespaceDispatch(lowerer, type, expr, loc);
  if (name === null) return null;
  const receiver = lowerer.lowerExpr(expr.expression);
  return {
    kind: "call",
    callee: name,
    args: [receiver, strLit(expr.name.text, loc)],
    type: DYN,
    loc,
  };
}

/** A module namespace taken as an untyped value (`{ ...ns }`, `{ iso: ns }`
 * in JavaScript): an object holding each value export, keyed in the
 * namespace's sorted key order. The copy is exact while every export is a
 * binding that never changes after initialization (const, function or
 * class); null for other namespaces, which keep their fence. The runtime
 * keeps the first copy it builds for a module and answers it to every later
 * request (module.namespaceCopy), so the value has Node's per-module
 * identity and answers util.types.isModuleNamespaceObject. */
export function moduleNamespaceObject(
  lowerer: Lowerer,
  ns: IrExpr & { type: IrType & { kind: "moduleNs" } },
): IrExpr | null {
  const source = lowerer.sourceFileOfModuleNamespace(ns.type);
  if (!source) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(source);
  if (!symbol) return null;
  const exports: { key: string; identifier: ts.Identifier }[] = [];
  let exact = true;
  const runtimeNames = lowerer.runtimeExportNames(source);
  // The module's resolved exports, which include `export *` members.
  for (const exported of lowerer.checker.getExportsOfModule(symbol)) {
    const key = ts.symbolName(exported);
    // A name a type-only export forwards has no runtime binding.
    if (!runtimeNames.has(key)) continue;
    const target =
      exported.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(exported) : exported;
    if (!(target.flags & ts.SymbolFlags.Value)) continue;
    const declaration = target.valueDeclaration;
    const identifier = declaration?.name as ts.Node | undefined;
    const immutable =
      declaration !== undefined &&
      (ts.isFunctionDeclaration(declaration) ||
        ts.isClassDeclaration(declaration) ||
        (ts.isVariableDeclaration(declaration) &&
          (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0));
    if (!identifier || !ts.isIdentifier(identifier) || !immutable) {
      exact = false;
      break;
    }
    exports.push({ key, identifier });
  }
  if (!exact) return null;
  exports.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const name = `%module.object:${ns.type.moduleId}`;
  const loc = ns.loc;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const context = newFnCtx(false, null, null, DYN);
    const previousClass = lowerer.currentClass;
    lowerer.currentClass = null;
    lowerer.fnStack.push(context);
    try {
      const fields = exports.map(({ key, identifier }) => ({
        key: strLit(key, loc),
        value: lowerer.lowerExprExpecting(identifier, DYN),
      }));
      if (fields.some((field) => field.value.type.kind !== "dyn")) return null;
      const fn: IrFunction = {
        name,
        params: [],
        returnType: DYN,
        locals: [...context.locals],
        body: [
          {
            kind: "return",
            value: {
              // The runtime keeps the first object it builds for a module,
              // so a namespace taken as a value twice is the same object,
              // and marks it as a module namespace for util.types.
              kind: "libCall",
              fn: "module.namespaceCopy",
              args: [strLit(ns.type.moduleId, loc), { kind: "dynObjLit", fields, type: DYN, loc }],
              type: DYN,
              loc,
            },
            loc,
          },
        ],
        loc,
      };
      lowerer.liftedFns.push(fn);
    } finally {
      lowerer.fnStack.pop();
      lowerer.currentClass = previousClass;
    }
  }
  const call: IrExpr = { kind: "call", callee: name, args: [], type: DYN, loc };
  if (ns.kind === "moduleNsRef") return call;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: ns, loc }],
    result: call,
    type: DYN,
    loc,
  };
}

/** The value of an export that is itself a module namespace (`export * as
 * Shapes from "./shapes"`, or `import * as Shapes from "./shapes"; export
 * default Shapes`): that module's own namespace object, the one a typed
 * reference boxed into an untyped slot answers (moduleNamespaceDyn). Null
 * when the export's target is not a compiled module of the program. */
function namespaceExportValue(lowerer: Lowerer, target: ts.Symbol, loc: SrcLoc): IrExpr | null {
  if ((target.flags & ts.SymbolFlags.ValueModule) === 0) return null;
  if (!target.declarations.some((declaration) => ts.isSourceFile(declaration))) return null;
  const type = lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(target));
  if (type?.kind !== "moduleNs") return null;
  return lowerer.moduleNamespaceDyn({ kind: "moduleNsRef", moduleId: type.moduleId, type, loc });
}

/** The getters under construction, by name: a module whose namespace
 * reaches itself through namespace exports (`a` exports `* as b`, `b`
 * exports `* as a`) names the getter being built instead of building it
 * again. Lowering is synchronous, so an entry lives only while its getter's
 * body is being lowered. */
const gettersInProgress = new Set<string>();

/** The compiled getter behind a namespace object: one lifted function per
 * module that answers an export's current value by name, plus the module's
 * sorted export names. An export whose value has no checked-dynamic form
 * throws its fence when it is read. */
function moduleNamespaceGetter(
  lowerer: Lowerer,
  ns: IrExpr & { type: IrType & { kind: "moduleNs" } },
): { name: string; keys: string[] } | null {
  const source = lowerer.sourceFileOfModuleNamespace(ns.type);
  if (!source) return null;
  const loc = ns.loc;
  const name = `%module.namespace:${ns.type.moduleId}`;
  /** One property of the namespace object: its key and the read that answers
   * it (the export's current value, checked-dynamic). */
  const entries: { key: string; node: ts.Node; make: () => IrExpr }[] = [];
  // A CommonJS module's exports are its export TABLE, not ES exports: the
  // module symbol carries none, so the table's names are the object's — the
  // value a require() of such a module answers.
  const cjsNames = isCjsJsFile(source, lowerer.program)
    ? cjsTableExportNamesInOrder(lowerer, source)
    : null;
  if (cjsNames !== null) {
    for (const key of cjsNames)
      entries.push({
        key,
        node: source,
        make: () => {
          const value = cjsExportValueByName(lowerer, source, key, source);
          if (value === null)
            lowerer.unsupported(
              "SC1090",
              source,
              `reading the export '${key}' through its module's exports object (the member has no static value)`,
            );
          return lowerer.coerceToExpected(value, DYN);
        },
      });
  } else {
    const symbol = lowerer.checker.getSymbolAtLocation(source);
    if (!symbol) return null;
    const runtimeNames = lowerer.runtimeExportNames(source);
    for (const exported of lowerer.checker.getExportsOfModule(symbol)) {
      // A name a type-only export forwards has no runtime binding.
      if (!runtimeNames.has(ts.symbolName(exported))) continue;
      const target =
        exported.flags & ts.SymbolFlags.Alias
          ? lowerer.checker.getAliasedSymbol(exported)
          : exported;
      if (!(target.flags & ts.SymbolFlags.Value)) continue;
      const key = ts.symbolName(exported);
      const declaration = target.valueDeclaration;
      const node = declaration ?? source;
      entries.push({
        key,
        node,
        make: () => {
          const identifier = declaration?.name as ts.Node | undefined;
          if (identifier && ts.isIdentifier(identifier))
            return lowerer.lowerExprExpecting(identifier, DYN);
          // `export default <expression>` and the anonymous default
          // class/function have no named binding to read. The module's
          // pre-registered default global holds the value the export
          // statement snapshotted — the same storage a default import
          // reads — so the namespace property answers it instead of
          // fencing. A default whose type has no checked-dynamic form
          // still fails the coercion below and keeps its fence.
          const storage = lowerer.globalsBySymbol.get(target);
          // An export that is another module's namespace has no binding
          // either: its value is that module's namespace object.
          const nested = storage ? null : namespaceExportValue(lowerer, target, loc);
          if (!storage && !nested) {
            lowerer.unsupported(
              "SC1090",
              node,
              `reading the unnamed export '${key}' through a module namespace object`,
            );
          }
          return nested ?? lowerer.coerceToExpected(varRef(storage!.id, storage!.type, loc), DYN);
        },
      });
    }
  }
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (!gettersInProgress.has(name) && lowerer.liftedFnNamed(name) === undefined) {
    const context = newFnCtx(false, null, null, DYN);
    const previousClass = lowerer.currentClass;
    lowerer.currentClass = null;
    lowerer.fnStack.push(context);
    gettersInProgress.add(name);
    try {
      const body: IrStmt[] = [];
      for (const { key, node, make } of entries) {
        const diagsBefore = lowerer.diags.length;
        let read: IrStmt[];
        try {
          const value = make();
          if (value.type.kind !== "dyn") {
            lowerer.unsupported(
              "SC1101",
              node,
              `reading the export '${key}' ('${lowerer.fmt(value.type)}') through a module namespace object`,
            );
          }
          read = [{ kind: "return", value, loc }];
        } catch (err) {
          if (!(err instanceof PoisonError)) throw err;
          const fence = lowerer.deferToRuntimeFence(diagsBefore, node, { kind: "statement" });
          if (!fence) throw err;
          read = [fence];
        }
        body.push({
          kind: "if",
          cond: {
            kind: "strEq",
            negated: false,
            left: varRef("key", STRING, loc),
            right: strLit(key, loc),
            type: { kind: "bool" },
            loc,
          },
          then: read,
          else_: null,
          loc,
        });
      }
      body.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
      lowerer.liftedFns.push({
        name,
        params: [{ localId: "key", name: "key", type: STRING }],
        returnType: DYN,
        locals: [{ id: "key", name: "key", type: STRING, mutable: false }, ...context.locals],
        body,
        loc,
      });
    } finally {
      gettersInProgress.delete(name);
      lowerer.fnStack.pop();
      lowerer.currentClass = previousClass;
    }
  }
  return { name, keys: entries.map(({ key }) => key) };
}

/** A module namespace taken as an untyped value whose exports a copy
 * cannot represent: a binding that can change after initialization (`let`,
 * `var`), or an export the copy cannot name. The value is the runtime's
 * namespace object (scr_module_namespace_value): one per module, whose
 * property reads call a compiled getter for the export's current value and
 * whose writes throw Node's TypeError. An export whose value has no
 * checked-dynamic form throws its fence when it is read, and listing the
 * object's keys or inspecting it throws the "not supported yet" error. */
export function moduleNamespaceValue(
  lowerer: Lowerer,
  ns: IrExpr & { type: IrType & { kind: "moduleNs" } },
): IrExpr | null {
  const getter = moduleNamespaceGetter(lowerer, ns);
  if (!getter) return null;
  const loc = ns.loc;
  const value: IrExpr = {
    kind: "libCall",
    fn: "module.namespaceValue",
    args: [
      strLit(ns.type.moduleId, loc),
      {
        kind: "arrayLit",
        elems: getter.keys.map((key) => strLit(key, loc)),
        type: arrayOf(STRING),
        loc,
      },
      {
        kind: "dynFrom",
        value: {
          kind: "closure",
          fnName: getter.name,
          captures: [],
          type: funcOf([STRING], DYN),
          loc,
        },
        type: DYN,
        loc,
      },
    ],
    type: DYN,
    loc,
  };
  if (ns.kind === "moduleNsRef") return value;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: ns, loc }],
    result: value,
    type: DYN,
    loc,
  };
}

/** A module namespace boxed for typed code through a dynamic slot
 * (`const u: unknown = ns`, `take(ns)`): Node's namespace object as
 * scr_module_namespace_dyn.c builds it — one non-extensible null-prototype
 * object per module whose own sorted export names are enumerable read-only
 * accessors, whose `Symbol.toStringTag` is "Module", whose reads call the same
 * compiled getter, and whose writes and coerces throw Node's TypeErrors. A
 * `node:` builtin has no compiled export table, so it keeps its fence. */
export function moduleNamespaceDynValue(
  lowerer: Lowerer,
  ns: IrExpr & { type: IrType & { kind: "moduleNs" } },
): IrExpr | null {
  const getter = moduleNamespaceGetter(lowerer, ns);
  if (!getter) return null;
  const loc = ns.loc;
  const value: IrExpr = {
    kind: "libCall",
    fn: "module.namespaceDyn",
    args: [
      strLit(ns.type.moduleId, loc),
      {
        kind: "arrayLit",
        elems: getter.keys.map((key) => strLit(key, loc)),
        type: arrayOf(STRING),
        loc,
      },
      {
        kind: "dynFrom",
        value: {
          kind: "closure",
          fnName: getter.name,
          captures: [],
          type: funcOf([STRING], DYN),
          loc,
        },
        type: DYN,
        loc,
      },
      {
        kind: "dynFrom",
        value: {
          kind: "libCall",
          fn: "sym.wellKnown",
          args: [strLit("toStringTag", loc)],
          type: SYMBOL_T,
          loc,
        },
        type: DYN,
        loc,
      },
    ],
    type: DYN,
    loc,
  };
  if (ns.kind === "moduleNsRef") return value;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: ns, loc }],
    result: value,
    type: DYN,
    loc,
  };
}

/** Sub-module members: `fs.promises` IS node:fs/promises, `path.posix` IS
 * node:path/posix, `util.types` IS node:util/types, as in Node. */
const BUILTIN_NAMESPACE_MEMBERS: Record<string, readonly string[]> = {
  fs: ["promises"],
  path: ["posix", "win32"],
  dns: ["promises"],
  util: ["types"],
};

/** Module-level objects the dyn lane answers as values
 * (lowerBuiltinMemberDynValue) that are neither lowered functions nor baked
 * constants: the constants objects. The box names them so a computed read
 * (`zlib["constants"]`) answers the same object the property form does
 * instead of undefined. Reading one of these through the box gets the live
 * reference to the singleton, so identity holds across both forms. */
const BUILTIN_VALUE_MEMBERS: Record<string, readonly string[]> = {
  crypto: ["constants", "subtle"],
  fs: ["constants"],
  "fs/promises": ["constants"],
  os: ["constants"],
  zlib: ["constants"],
};

/** A `node:` builtin namespace boxed as a checked-dynamic value. A builtin
 * has no compiled source, so the key list comes from the compiler's own
 * member tables (surfaces.ts `builtinModuleMemberNames`) plus the
 * sub-module members above; the getter is one lifted function over the
 * values those members lower to (the same `module.namespaceDyn` object
 * `moduleNamespaceDynValue` builds for a compiled module). A member with no
 * value lowering is left out of the box, so a read of it fails the checked
 * cast rather than answering a value Node would not give. Null when the
 * module has no servable member at all. */
export function moduleNamespaceBuiltinDynValue(
  lowerer: Lowerer,
  moduleId: string,
  loc: SrcLoc,
  /** Whether the value is the module's ES module namespace object (an
   * `import * as ns` or dynamic import value), which Node brands as a
   * module namespace. A sub-namespace member (`fs.promises`,
   * `util.types`) is the module's CommonJS exports object instead: the same
   * object shape without the brand (util.types.isModuleNamespaceObject
   * answers false for it), and a distinct object from the namespace value. */
  esmNamespace = true,
): IrExpr | null {
  if (!moduleId.startsWith("builtin:")) return null;
  // The runtime keys its per-module objects by the id, and brands a box
  // whose id names an ES module namespace ("file:" or "esm:"). The prefix
  // also keeps the namespace value distinct from the sub-namespace member's
  // exports object, as in Node.
  const boxId = esmNamespace ? `esm:${moduleId}` : moduleId;
  const module = moduleId.slice("builtin:".length);
  const name = `%module.namespace:${moduleId}`;
  let keys = lowerer.builtinNamespaceBoxKeys.get(moduleId);
  if (keys === undefined) {
    const context = newFnCtx(false, null, null, DYN);
    const previousClass = lowerer.currentClass;
    lowerer.currentClass = null;
    lowerer.fnStack.push(context);
    try {
      const body: IrStmt[] = [];
      const served: string[] = [];
      for (const key of builtinBoxMemberNames(lowerer, module)) {
        const value = builtinBoxMemberValue(lowerer, module, key, loc);
        if (value === null) continue;
        served.push(key);
        body.push({
          kind: "if",
          cond: {
            kind: "strEq",
            negated: false,
            left: varRef("key", STRING, loc),
            right: strLit(key, loc),
            type: { kind: "bool" },
            loc,
          },
          then: [{ kind: "return", value, loc }],
          else_: null,
          loc,
        });
      }
      if (served.length === 0) return null;
      body.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
      lowerer.liftedFns.push({
        name,
        params: [{ localId: "key", name: "key", type: STRING }],
        returnType: DYN,
        locals: [{ id: "key", name: "key", type: STRING, mutable: false }, ...context.locals],
        body,
        loc,
      });
      keys = served;
      lowerer.builtinNamespaceBoxKeys.set(moduleId, keys);
    } finally {
      lowerer.fnStack.pop();
      lowerer.currentClass = previousClass;
    }
  }
  const value: IrExpr = {
    kind: "libCall",
    fn: "module.namespaceDyn",
    args: [
      strLit(boxId, loc),
      {
        kind: "arrayLit",
        elems: keys.map((key) => strLit(key, loc)),
        type: arrayOf(STRING),
        loc,
      },
      {
        kind: "dynFrom",
        value: {
          kind: "closure",
          fnName: name,
          captures: [],
          type: funcOf([STRING], DYN),
          loc,
        },
        type: DYN,
        loc,
      },
      {
        kind: "dynFrom",
        value: {
          kind: "libCall",
          fn: "sym.wellKnown",
          args: [strLit("toStringTag", loc)],
          type: SYMBOL_T,
          loc,
        },
        type: DYN,
        loc,
      },
    ],
    type: DYN,
    loc,
  };
  return value;
}

/** Whether the boxed value of a builtin module namespace serves `member`:
 * the member has a checked-dynamic value lowering, so a read through the
 * box answers what Node's module object holds. An unserved member reads
 * undefined there, and a caller that needs Node's answer has to fall back
 * to the module's static member tables. Builds (and caches) the box when
 * this is the first ask. */
export function builtinNamespaceBoxServes(
  lowerer: Lowerer,
  moduleId: string,
  member: string,
  loc: SrcLoc,
): boolean {
  if (!moduleId.startsWith("builtin:")) return false;
  if (!lowerer.builtinNamespaceBoxKeys.has(moduleId))
    moduleNamespaceBuiltinDynValue(lowerer, moduleId, loc);
  return lowerer.builtinNamespaceBoxKeys.get(moduleId)?.includes(member) ?? false;
}

/** Every member key the box tries, sorted: the lowering tables' value
 * members, the exports the pinned Node's census lists for the module (so a
 * data member served by its own branch, `module.builtinModules`, and any
 * other member with a value lowering behind the census is not left out),
 * the sub-module members and the module-level objects. */
function builtinBoxMemberNames(lowerer: Lowerer, module: string): string[] {
  const names = new Set<string>(builtinModuleMemberNames(lowerer, module));
  const census = BUILTIN_MODULE_MEMBERS[module];
  if (census !== undefined) for (const key of census.keys) names.add(key);
  for (const sub of BUILTIN_NAMESPACE_MEMBERS[module] ?? []) names.add(sub);
  for (const value of BUILTIN_VALUE_MEMBERS[module] ?? []) names.add(value);
  return [...names].sort();
}

/** One box member as a dyn value, or null when the tables answer no value
 * for it. A member whose lowering reports a diagnostic is skipped with its
 * diagnostics (and any lifted function it created) rolled back: the box
 * serves the members it can, and reading an unserved one fails the checked
 * cast. */
function builtinBoxMemberValue(
  lowerer: Lowerer,
  module: string,
  key: string,
  loc: SrcLoc,
): IrExpr | null {
  const mark = lowerer.diags.length;
  const liftedMark = lowerer.liftedFns.length;
  try {
    const sub = builtinSubModuleOf(module, key);
    const value: IrExpr | null =
      sub !== null
        ? {
            kind: "moduleNsRef",
            moduleId: `builtin:${sub}`,
            type: { kind: "moduleNs", moduleId: `builtin:${sub}` },
            loc,
          }
        : lowerer.lowerBuiltinMemberDynValue(module, key, loc);
    if (value === null) return null;
    const dyn = value.type.kind === "dyn" ? value : lowerer.coerceToExpected(value, DYN);
    if (dyn.type.kind !== "dyn") return null;
    return dyn;
  } catch (err) {
    if (!(err instanceof PoisonError)) throw err;
    lowerer.diags.length = mark;
    lowerer.liftedFns.length = liftedMark;
    return null;
  }
}

/** `module.sub` as its own supported builtin module, or null. */
function builtinSubModuleOf(module: string, key: string): string | null {
  if (!(BUILTIN_NAMESPACE_MEMBERS[module] ?? []).includes(key)) return null;
  return canonicalBuiltinModule(`${module}/${key}`);
}

/** How an expression holds an ESM module namespace value, or null when it
 * does not provably hold one: a namespace import binding (`import * as ns`)
 * evaluates nothing, while `await import(...)` and a constant initialized
 * with either evaluate (the import suspends and can reject, and a constant
 * read before its declaration throws). The checker's moduleNs type alone
 * does not qualify: an assertion gives any object that type, and a builtin
 * sub-module member (`fs.promises`) is Node's CommonJS exports object, which
 * is no namespace. */
function esmNamespaceOperand(lowerer: Lowerer, node: ts.Expression): "binding" | "read" | null {
  const operand = withoutParenthesesTypeWrappers(node);
  if (lowerer.mapTypeOf(lowerer.typeOf(operand))?.kind !== "moduleNs") return null;
  if (ts.isAwaitExpression(operand)) {
    const awaited = withoutParenthesesTypeWrappers(operand.expression);
    return ts.isCallExpression(awaited) && awaited.expression.kind === ts.SyntaxKind.ImportKeyword
      ? "read"
      : null;
  }
  if (!ts.isIdentifier(operand)) return null;
  // The binding's own declaration, not the module symbol the alias
  // resolves to (whose declaration is the source file).
  const declaration = lowerer.checker.getSymbolAtLocation(operand)?.declarations[0];
  if (declaration === undefined) return null;
  if (ts.isNamespaceImport(declaration)) return "binding";
  return ts.isVariableDeclaration(declaration) &&
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0 &&
    declaration.initializer !== undefined &&
    esmNamespaceOperand(lowerer, declaration.initializer) !== null
    ? "read"
    : null;
}

/** A util.types brand question asked of an ESM namespace value directly
 * (lowerUtilTypeCall hands every `util.types.*(...)` call here):
 * `isModuleNamespaceObject` answers true and every other brand false, as
 * Node answers for a namespace object. The call site is where the compiler
 * knows the value, so the answer also holds for the namespaces whose
 * untyped form is a module value (`node:path`) or a per-source copy
 * (JavaScript sources); a namespace that has left for an untyped slot
 * answers through the runtime's brand check instead, which recognizes the
 * boxed program namespaces. Null for a first argument that is not provably
 * a namespace. */
export function utilTypesNamespaceAnswer(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: string,
  loc: SrcLoc,
): IrExpr | null {
  const first = expr.arguments.nodes[0];
  const operand = first === undefined ? null : esmNamespaceOperand(lowerer, first);
  if (first === undefined || operand === null) return null;
  const answer: IrExpr = {
    kind: "boolLit",
    value: member === "isModuleNamespaceObject",
    type: BOOL,
    loc,
  };
  // The caller refused spread arguments, so every evaluation here runs
  // once, in source order.
  const stmts: IrStmt[] = [];
  if (operand === "read")
    stmts.push({ kind: "exprStmt", expr: lowerer.lowerExpr(first), loc: locOf(first) });
  for (const other of expr.arguments.nodes.slice(1))
    stmts.push({ kind: "exprStmt", expr: lowerer.lowerExpr(other), loc: locOf(other) });
  return stmts.length === 0 ? answer : { kind: "seqExpr", stmts, result: answer, type: BOOL, loc };
}

/** A static member read on a module namespace object whose value the checker
 * cannot resolve (`(ns as any).name`): the value the module exports under
 * that name — a named binding live, an expression default from the storage
 * the export statement filled — or `undefined` for a name it does not
 * export. Node reads a namespace object like any other object: only an
 * import of a missing name is a load-time error, and shipped JavaScript
 * probes a package's dev-only members exactly this way (`Scheduler.log` in
 * react-dom's startup).
 *
 * The receiver still runs first: `(log(), ns as any).name` evaluates `log()`
 * before the read, whatever the member answers. Null for a builtin's
 * namespace, which the standard-library lowering answers. */
export function lowerModuleNamespaceMember(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  receiver: IrExpr,
): IrExpr | null {
  const namespace = receiver.type;
  if (namespace.kind !== "moduleNs" || namespace.moduleId.startsWith("builtin:")) return null;
  const source = lowerer.sourceFileOfModuleNamespace(namespace);
  if (!source) return null;
  const loc = locOf(expr);
  const name = expr.name.text;
  const symbol = lowerer.checker.getSymbolAtLocation(source);
  const runtimeNames = lowerer.runtimeExportNames(source);
  let value: IrExpr | null = null;
  for (const exported of symbol ? lowerer.checker.getExportsOfModule(symbol) : []) {
    if (ts.symbolName(exported) !== name) continue;
    value = namespaceMemberValue(lowerer, expr, exported, name, runtimeNames);
    break;
  }
  const answer = value ?? dynUndefinedExpr(loc);
  if (!nsReceiverEvaluates(expr.expression)) return answer;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: receiver, loc: receiver.loc }],
    result: answer,
    type: answer.type,
    loc: answer.loc,
  };
}

/** The value a namespace property read answers for one export. */
function namespaceMemberValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  exported: ts.Symbol,
  name: string,
  runtimeNames: ReadonlySet<string>,
): IrExpr | null {
  // A name a type-only export forwards has no runtime binding.
  if (!runtimeNames.has(name)) return null;
  const target =
    exported.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(exported) : exported;
  if (!(target.flags & ts.SymbolFlags.Value)) return null;
  const loc = locOf(expr);
  // An export that IS a module namespace (`export * as boxed from "./m"`,
  // `import * as m from "./m"; export { m as default }`): the read answers
  // that module's own namespace object, the value a typed reference boxed
  // into an untyped slot already gets.
  const nested = namespaceExportValue(lowerer, target, loc);
  if (nested !== null) return nested;
  // The module global the export owns, following any `export … from` chain:
  // an expression default (`export default 42`), a CommonJS
  // `exports.name = <expr>`, and the SNAPSHOT a default over a mutable
  // binding takes.
  const stored = exportStorageOf(lowerer, exported);
  // `default` is a snapshot of the export statement, not a live view of the
  // binding it names, and a re-export is alias plumbing whose value (a
  // snapshot again, when it forwards a default) lives where the source module
  // keeps it. Both read that storage; a plain named export reads its
  // declaration live below.
  const alias = (exported.flags & ts.SymbolFlags.Alias) !== 0;
  if ((name === "default" || alias) && stored !== undefined)
    return varRef(stored.id, stored.type, loc);
  // A named binding reads live, like the import of the same name.
  const identifier = target.valueDeclaration?.name as ts.Node | undefined;
  if (identifier !== undefined && ts.isIdentifier(identifier))
    return lowerer.lowerExprExpecting(identifier, DYN);
  if (stored !== undefined) return varRef(stored.id, stored.type, loc);
  return anonymousDefaultValue(lowerer, expr, exported, target, loc);
}

/** An anonymous `export default function () {}` / `export default class {}`:
 * the declaration is the export's only value. A function reads as the
 * zero-capture closure the identifier path builds for a named declaration
 * (interned per function, so the same value answers every read, with its
 * `length`); a class reads as its class object. */
function anonymousDefaultValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  exported: ts.Symbol,
  target: ts.Symbol,
  loc: SrcLoc,
): IrExpr | null {
  const decl = target.valueDeclaration;
  if (decl === undefined) return null;
  if (ts.isFunctionDeclaration(decl)) {
    const sig = lowerer.fnSigsBySymbol.get(exported) ?? lowerer.fnSigsBySymbol.get(target);
    if (sig === undefined) return null;
    lowerer.noteEdge(sig.name);
    const funcType = funcTypeFromParamShapes(sig.params, sig.returnType);
    if (funcType.kind !== "func") return null;
    return argumentCountValue(lowerer, decl, expr, {
      kind: "closure",
      fnName: sig.name,
      captures: [],
      type: funcType,
      loc,
    });
  }
  if (ts.isClassDeclaration(decl)) {
    const info = lowerer.classBySymbol.get(exported) ?? lowerer.classBySymbol.get(target);
    return info === undefined ? null : lowerer.classValueRef(info, expr);
  }
  return null;
}

/** The module global an export owns, following its alias chain one step at a
 * time: `export { v } from "./m"`, `import v from "./m"; export { v }`, a
 * local specifier without a rename, and a default over a mutable binding all
 * pass the value along. Each step is alias plumbing with no storage of its
 * own, so the value lives where the chain reaches storage — the FIRST step
 * that owns one, which keeps a snapshot a snapshot (a default over a mutable
 * binding stopped there when the export statement ran) and a live binding
 * live. Undefined for an export whose value only its declaration names. */
function exportStorageOf(lowerer: Lowerer, symbol: ts.Symbol): IrGlobal | undefined {
  const seen = new Set<ts.Symbol>();
  let current: ts.Symbol | undefined = symbol;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const stored = lowerer.globalsBySymbol.get(current);
    if (stored !== undefined) return stored;
    // The chain ends at the first symbol that is not an alias (the checker
    // answers getImmediateAliasedSymbol only for aliases).
    if ((current.flags & ts.SymbolFlags.Alias) === 0) return undefined;
    current = lowerer.checker.getImmediateAliasedSymbol(current);
  }
  return undefined;
}
