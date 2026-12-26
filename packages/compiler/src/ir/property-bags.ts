import { dynUndefinedExpr } from "./build.js";
import {
  exprFunctionReference,
  FUNCTION_REFERENCE_KINDS,
  moduleFunctionReferences,
} from "./function-references.js";
import { dynamicFieldStores } from "./int32-slots.js";
import {
  DYN_CLASS_PROPERTIES,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrLibFn,
  type IrModule,
  type IrStmt,
  type IrType,
} from "./ir.js";
import { eachNodeOfKinds, type IrNodeIndex, type IrNodeKind } from "./node-index.js";
import { transformStmtList } from "./traverse.js";

/** The nodes the bag analysis reads: stores of a bag, calls, property
 * stores and function references. */
const BAG_FACT_KINDS: readonly IrNodeKind[] = [
  "fieldSet",
  "call",
  "libCall",
  ...FUNCTION_REFERENCE_KINDS,
];

/** Names of the lowering's lazily created property-bag accessors
 * (class-dynamic-dispatch.ts). Only direct calls reach them. */
function isPropertyBagHelper(name: string): boolean {
  return name.startsWith("%dyn.class.") || name.startsWith("%class.properties:");
}

/** The lowering's class property dispatch and bag accessors: one function
 * serves every class the site's receiver may be, so its own `dyn` receiver
 * says nothing about which classes reach it, and the store site that calls
 * it says everything. A closure of the source (`%fn.*`) is not scaffolding:
 * its receiver comes from the source's own parameters and captures. */
function isPropertyDispatch(name: string): boolean {
  return name.startsWith("%dyn.") || name.startsWith("%class.");
}

/** The checked-dynamic operations that add a property to an object, with the
 * position of the object's argument. They are the operations whose live view
 * commit copies the properties it did not find into an instance's bag. */
const PROPERTY_STORE_ARGS: ReadonlyMap<IrLibFn, number> = new Map<IrLibFn, number>([
  ["dyn.keySet", 0],
  ["dyn.keySetComputed", 0],
  ["dyn.defineProperty", 0],
  ["dyn.definePropertyShapes", 0],
  ["dyn.defineProps", 0],
  ["dyn.definePropsShapes", 0],
  ["dyn.reflectSet", 0],
  ["dyn.reflectDefine", 0],
  ["dyn.assign", 0],
  ["dyn.assignAll", 0],
  ["dyn.bagSet", 3],
]);

/** Further arguments of a store that receive the property. `Reflect.set`
 * defines the property on its fourth argument (the receiver), not on the
 * target it reads descriptors from; a missing receiver means the target,
 * which the store's own position already covers. */
const PROPERTY_STORE_RECEIVER_ARGS: ReadonlyMap<IrLibFn, number> = new Map<IrLibFn, number>([
  ["dyn.reflectSet", 3],
]);

/** A receiver whose evaluation has no effect, so a read of it may be dropped. */
function pureReceiver(expr: IrExpr): boolean {
  if (expr.kind === "varRef") return true;
  if (expr.kind === "downcast" || expr.kind === "unionNarrow") return pureReceiver(expr.value);
  return false;
}

/** The value an identity-preserving conversion or a sequence passes to its
 * result: what receiverCanBeInstance (class-dynamic-dispatch.ts) looks
 * through to read a receiver's static type. Field-wise reads only: a walked
 * IR node's fields are untyped here, and a cast that claimed them as IR
 * values would reject a literal's own payload (numLit.value is a number)
 * that the walk never reads. */
function innermostValue(expr: unknown): unknown {
  let value = expr;
  for (let steps = 0; steps < 64; steps++) {
    if (value === null || typeof value !== "object") break;
    const node = value as { kind?: unknown; value?: unknown; result?: unknown };
    if (node.kind === "dynFrom" || node.kind === "downcast" || node.kind === "unionNarrow") {
      value = node.value;
    } else if (node.kind === "seqExpr") {
      value = node.result;
    } else break;
  }
  return value;
}

/** The hierarchies a store can add a property to, from the receiver's static
 * type: `unknown` when the value may be any class instance (a checked
 * dynamic value can hold one), the hierarchy roots of the classes the type
 * names, and none for a type no class instance can have. This mirrors the
 * lowering's receiverCanBeInstance, which decides whether a dynamic access
 * site gets class branches at all: a `record` made dynamic is still a
 * record, and an array, a string or a function is never an instance. */
function receiverRoots(
  expr: unknown,
  rootOf: (name: string) => string,
  unions: ReadonlyMap<string, readonly IrType[]>,
  defs?: ReadonlyMap<string, unknown>,
  globals?: ReadonlyMap<string, unknown>,
  seen = new Set<string>(),
): Set<string> | "unknown" {
  const visit = (type: unknown): Set<string> | "unknown" => {
    if (type === null || typeof type !== "object") return new Set();
    const node = type as { kind?: unknown; className?: unknown; unionId?: unknown };
    switch (node.kind) {
      case "object":
        return typeof node.className === "string" ? new Set([rootOf(node.className)]) : new Set();
      case "dyn":
      case "jsval":
        return "unknown";
      case "union": {
        const unionId = typeof node.unionId === "string" ? node.unionId : null;
        if (unionId === null || seen.has(unionId)) return new Set();
        seen.add(unionId);
        const roots = new Set<string>();
        for (const arm of unions.get(unionId) ?? []) {
          const armRoots = visit(arm);
          if (armRoots === "unknown") return "unknown";
          for (const root of armRoots) roots.add(root);
        }
        return roots;
      }
      default:
        return new Set();
    }
  };
  const value = innermostValue(expr);
  if (value === null || typeof value !== "object") return new Set();
  const node = value as { kind?: unknown; type?: unknown; localId?: unknown };
  // A dynamic object or array literal is a plain object or array: it is
  // never a class instance, whatever its checked-dynamic type says.
  if (node.kind === "dynObjLit" || node.kind === "dynArrLit" || node.kind === "arrayLit")
    return new Set();
  // A lowering temporary can hold the checked dynamic conversion of a
  // record or class the source named: follow a local bound once to the
  // value it holds. A local with no single binding in this function (a
  // parameter, a capture) keeps its own type.
  if (node.kind === "varRef" && typeof node.localId === "string") {
    const typeKind = (node.type as { kind?: unknown } | null | undefined)?.kind;
    if (typeKind === "dyn" || typeKind === "jsval") {
      const bound = defs?.get(node.localId) ?? globals?.get(node.localId);
      if (bound !== undefined && bound !== null && !seen.has(node.localId)) {
        seen.add(node.localId);
        return receiverRoots(bound, rootOf, unions, defs, globals, seen);
      }
    }
  }
  return visit(node.type);
}

/** The single definition of each local of a function body, for
 * receiverRoots. A local the body writes more than once, or writes through
 * an expression assignment, resolves to nothing: the store could see another
 * value. */
function localDefinitions(body: readonly IrStmt[]): Map<string, unknown> {
  const defs = new Map<string, unknown>();
  const written = new Set<string>();
  const bind = (localId: string, value: unknown): void => {
    if (written.has(localId)) {
      defs.set(localId, null);
      return;
    }
    written.add(localId);
    defs.set(localId, value);
  };
  const write = (localId: string): void => {
    written.add(localId);
    defs.set(localId, null);
  };
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as { kind?: unknown; localId?: unknown; init?: unknown };
    if (node.kind === "varDecl" && typeof node.localId === "string" && node.init != null)
      bind(node.localId, node.init);
    else if (
      (node.kind === "assign" || node.kind === "assignExpr" || node.kind === "incDec") &&
      typeof node.localId === "string"
    )
      write(node.localId);
    for (const child of Object.values(value)) visit(child);
  };
  visit(body);
  return defs;
}

/** The parameter position a store helper's receiver argument comes from,
 * following `dynFrom` wrappers and locals bound once: the call's argument at
 * that position is the object the store can reach. Null when the receiver is
 * built inside the helper, so that the call site cannot name it. */
function receiverParameter(fn: IrFunction): number | null {
  const bindings = new Map<string, unknown>();
  const collect = (stmts: readonly IrStmt[]): void => {
    for (const stmt of stmts) {
      if (stmt.kind === "varDecl" && stmt.init !== null) bind(stmt.localId, stmt.init);
      else if (stmt.kind === "assign") bind(stmt.localId, stmt.value);
      else if (stmt.kind === "if") {
        collect(stmt.then);
        if (stmt.else_ !== null) collect(stmt.else_);
      } else if (stmt.kind === "block") collect(stmt.body);
    }
  };
  const bind = (localId: string, value: unknown): void => {
    bindings.set(localId, bindings.has(localId) ? null : value);
  };
  collect(fn.body);
  const findReceiver = (value: unknown): unknown => {
    if (value === null || typeof value !== "object") return null;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findReceiver(item);
        if (found !== null) return found;
      }
      return null;
    }
    const node = value as { kind?: unknown; fn?: unknown; args?: unknown };
    if (node.kind === "libCall" && typeof node.fn === "string") {
      const fnName = node.fn as IrLibFn;
      const position = PROPERTY_STORE_ARGS.get(fnName);
      if (position !== undefined) {
        const args = Array.isArray(node.args) ? (node.args as unknown[]) : undefined;
        const extra = PROPERTY_STORE_RECEIVER_ARGS.get(fnName);
        // The receiver a Reflect.set store writes, when the site names it.
        if (extra !== undefined && args?.[extra] !== undefined) return args[extra];
        return args?.[position] ?? null;
      }
    }
    for (const child of Object.values(value)) {
      const found = findReceiver(child);
      if (found !== null) return found;
    }
    return null;
  };
  const receiver = findReceiver(fn.body);
  if (receiver === null || receiver === undefined) return null;
  let value: unknown = innermostValue(receiver);
  for (let steps = 0; steps < 64; steps++) {
    if (value === null || typeof value !== "object") return null;
    const node = value as { kind?: unknown; value?: unknown; localId?: unknown };
    if (node.kind === "dynCheck") {
      value = innermostValue(node.value);
      continue;
    }
    if (node.kind !== "varRef" || typeof node.localId !== "string") return null;
    const localId = node.localId;
    const index = fn.params.findIndex((param) => param.localId === localId);
    if (index >= 0) return index;
    const bound = bindings.get(localId);
    if (bound === undefined || bound === null) return null;
    value = innermostValue(bound);
  }
  return null;
}

/** The single assignment of each module global: a global assigned once has
 * that value at every store that reads it (or none yet, which is no class
 * instance). */
function moduleGlobalDefinitions(mod: IrModule): Map<string, unknown> {
  const globals = new Set((mod.globals ?? []).map((global) => global.id));
  const defs = new Map<string, unknown>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    // `value` and `init` hold an IR node OR a literal's own payload (a
    // number, a string, a boolean): claiming IrExpr here makes the checked
    // conversion of an untyped node reject a literal node at $.value, where
    // a dynamic read would simply not look. Read them as unknown.
    const node = value as { kind?: unknown; localId?: unknown; init?: unknown; value?: unknown };
    if (typeof node.localId === "string" && globals.has(node.localId)) {
      // An assignment expression (`a = b = x`, a comma operator, a
      // conditional arm) or an increment can run at any point and any
      // number of times, so a global it targets has no fixed definition.
      if (node.kind === "assignExpr" || node.kind === "incDec") {
        defs.set(node.localId, null);
        for (const child of Object.values(value)) visit(child);
        return;
      }
    }
    if (
      typeof node.localId === "string" &&
      globals.has(node.localId) &&
      (node.kind === "assign" || (node.kind === "varDecl" && node.init !== undefined))
    ) {
      // A definition the analysis can follow must be an IR node; a literal
      // (a number, a string) leaves the global without one.
      const stored = node.kind === "assign" ? node.value : node.init;
      defs.set(
        node.localId,
        stored !== null && stored !== undefined && !defs.has(node.localId) ? stored : null,
      );
    }
    for (const child of Object.values(value)) visit(child);
  };
  for (const fn of mod.functions) visit(fn.body);
  return defs;
}

/** Drops the hidden property bag (DYN_CLASS_PROPERTIES) of the classes whose
 * bag nothing stores.
 *
 * A class whose instances reach checked-dynamic code gets the bag throughout
 * its hierarchy. The bag holds the properties that dynamic stores add to an
 * instance. It is stored by the lazy initializers of the property-bag
 * accessors (a `fieldSet` of the bag, which carries the class prototype when
 * the class has prototype data) and by the live view commit after a runtime
 * store into the view (dynamicFieldStores audits those stores).
 *
 * A hierarchy keeps its bag when something can add a property to it: a store
 * whose receiver can be one of its instances, a function outside the
 * lowering's helpers that writes the bag, field presence tracking
 * (JavaScript classes), or a bag initializer that carries prototype data.
 * Which classes a dynamic access site can reach is read from the receiver's
 * static type (receiverRoots): a store on a record, an array or another
 * non-class value reaches no class, and a store on a checked dynamic value
 * keeps every hierarchy, since such a value may hold any instance. Every
 * other hierarchy's classes keep no slot for the bag, its reads are
 * undefined, and the uncalled bag-writing accessors are removed. Library
 * builds keep every bag. `nodes`, an index of `mod`, gives the nodes the
 * analysis reads without walking the bodies. */
export function dropUnwrittenPropertyBags(mod: IrModule, nodes?: IrNodeIndex): IrModule {
  if (mod.lib !== undefined) return mod;
  const classes = mod.classes ?? [];
  if (!classes.some((cls) => cls.fields.some((field) => field.name === DYN_CLASS_PROPERTIES)))
    return mod;

  const byName = new Map(classes.map((cls) => [cls.name, cls]));
  // The bag sits at one offset throughout a hierarchy: it is kept or dropped
  // for the whole hierarchy below its topmost compiled class.
  const rootOf = (name: string): string => {
    let current = byName.get(name);
    while (current?.base !== undefined) {
      const base = byName.get(current.base);
      if (!base || base.runtime) break;
      current = base;
    }
    return current?.name ?? name;
  };
  const unions = new Map((mod.unions ?? []).map((union) => [union.id, union.arms]));

  const stores = dynamicFieldStores(mod, undefined, undefined, nodes);
  const hasStores = stores.all || stores.names.size > 0;

  // The bag field sets of every function, the functions it calls, and the
  // functions its code references as a value (whose callers it does not
  // show).
  const writes = new Map<string, Set<string>>();
  const prototypeBags = new Map<string, Set<string>>();
  const called = new Set<string>();
  const calls = new Map<string, Set<string>>();
  const referenced = new Set<string>(moduleFunctionReferences(mod));
  const storeFns = new Set<string>();
  let storesLength = false;
  const scan = nodes?.scan(BAG_FACT_KINDS);
  for (const fn of mod.functions) {
    eachNodeOfKinds(fn, scan, (node, statement) => {
      if (statement) {
        const stmt = node as IrStmt;
        if (stmt.kind === "fieldSet" && stmt.field === DYN_CLASS_PROPERTIES) {
          const written = writes.get(fn.name) ?? new Set<string>();
          written.add(rootOf(stmt.className));
          writes.set(fn.name, written);
          // A bag created with a prototype carries the class's prototype
          // data into for-in and property lookups; a plain empty bag holds
          // nothing a read could observe.
          if (stmt.value.kind !== "dynObjLit" || (stmt.value.fields?.length ?? 0) > 0) {
            const roots = prototypeBags.get(fn.name) ?? new Set<string>();
            roots.add(rootOf(stmt.className));
            prototypeBags.set(fn.name, roots);
          }
        }
        return;
      }
      const expr = node as IrExpr;
      if (expr.kind === "call") {
        if (expr.callee !== fn.name) {
          called.add(expr.callee);
          const targets = calls.get(fn.name) ?? new Set<string>();
          targets.add(expr.callee);
          calls.set(fn.name, targets);
        }
      } else if (expr.kind === "libCall" && PROPERTY_STORE_ARGS.has(expr.fn)) {
        storeFns.add(fn.name);
      }
      // A length write is array-only where the receiver is a real array;
      // every other receiver stores the instance's own `length`, the same
      // as dyn.keySet, and the store analysis says so by naming it.
      if (
        expr.kind === "libCall" &&
        expr.fn === "dyn.arrayLengthSet" &&
        (stores.all || stores.names.has("length"))
      )
        storesLength = true;
      const referencedFn = exprFunctionReference(expr);
      if (referencedFn !== undefined) referenced.add(referencedFn);
    });
  }
  // A helper that only reaches a store through another helper is an entry
  // too: its callers carry the stored-into value.
  let grew = true;
  while (grew) {
    grew = false;
    for (const [fn, targets] of calls) {
      if (storeFns.has(fn) || !isPropertyDispatch(fn)) continue;
      for (const target of targets)
        if (storeFns.has(target)) {
          storeFns.add(fn);
          grew = true;
          break;
        }
    }
  }
  // Only the lowering's shared dispatch helpers are read from their call
  // sites: a source function, a module initializer or a source closure
  // carries its stores in its own body, which the scan below reads.
  const helperStores = new Set<string>();
  for (const name of storeFns) if (isPropertyDispatch(name)) helperStores.add(name);

  // The hierarchies a dynamic store can add a property to, read at the entry
  // of each store path: a store written in the program itself, or a call to
  // a lowering helper that stores, whose argument names the stored-into
  // value.
  const moduleGlobals = moduleGlobalDefinitions(mod);
  const reached = new Set<string>();
  let reachesAll = false;
  const keepReached = (roots: Set<string> | "unknown"): void => {
    if (roots === "unknown") reachesAll = true;
    else for (const root of roots) reached.add(root);
  };
  if (storesLength) reachesAll = true;
  if (hasStores && !reachesAll) {
    const receiverIndex = new Map<string, number | null>();
    for (const name of helperStores) {
      const fn = mod.functions.find((candidate) => candidate.name === name);
      // A dispatch helper's first parameter is the value stored into; its
      // body may hand a normalized copy of it to the store, which names no
      // parameter, and the call site still names the value.
      receiverIndex.set(
        name,
        fn === undefined ? null : (receiverParameter(fn) ?? (isPropertyDispatch(name) ? 0 : null)),
      );
    }
    for (const fn of mod.functions) {
      if (reachesAll) break;
      // A shared dispatch helper's own receiver is the checked dynamic value
      // every class of its site shares; the store site that calls it names
      // the value stored into. A source closure is read like source code.
      const dispatch = isPropertyDispatch(fn.name);
      const defs = dispatch ? undefined : localDefinitions(fn.body);
      const visit = (value: unknown): void => {
        if (reachesAll || value === null || typeof value !== "object") return;
        if (Array.isArray(value)) {
          for (const item of value) visit(item);
          return;
        }
        const node = value as {
          kind?: unknown;
          fn?: unknown;
          args?: unknown;
          callee?: unknown;
        };
        const args = Array.isArray(node.args) ? (node.args as unknown[]) : undefined;
        if (node.kind === "libCall" && typeof node.fn === "string") {
          const fnName = node.fn as IrLibFn;
          const position = PROPERTY_STORE_ARGS.get(fnName);
          if (position !== undefined && !dispatch) {
            const receiver = args?.[position];
            if (receiver !== undefined)
              keepReached(receiverRoots(receiver, rootOf, unions, defs, moduleGlobals));
            const extra = PROPERTY_STORE_RECEIVER_ARGS.get(fnName);
            if (extra !== undefined) {
              // Reflect.set defines the property on its receiver. A site that
              // does not name it may hand any value there: keep every bag.
              const written = args?.[extra];
              if (written === undefined) reachesAll = true;
              else keepReached(receiverRoots(written, rootOf, unions, defs, moduleGlobals));
            }
          }
        } else if (node.kind === "call" && typeof node.callee === "string" && !dispatch) {
          const callee = node.callee;
          if (helperStores.has(callee)) {
            // A helper the program holds as a value has callers the module
            // does not show.
            if (referenced.has(callee)) reachesAll = true;
            else {
              const index = receiverIndex.get(callee);
              const receiver = index === null || index === undefined ? undefined : args?.[index];
              if (receiver === undefined) reachesAll = true;
              else keepReached(receiverRoots(receiver, rootOf, unions, defs, moduleGlobals));
            }
          }
        }
        for (const child of Object.values(value)) visit(child);
      };
      visit(fn.body);
    }
  }

  // Field presence tracking (JavaScript classes) keeps the bag it records into.
  const kept = new Set(classes.filter((cls) => cls.tracksOwnFields).map((cls) => rootOf(cls.name)));
  if (hasStores) {
    if (reachesAll) {
      // A checked dynamic value may hold any instance: every hierarchy that
      // has a bag can be stored into.
      for (const cls of classes) kept.add(rootOf(cls.name));
    } else for (const root of reached) kept.add(root);
  }
  // A bag write outside the lowering's helpers is a store of its own.
  for (const [name, roots] of writes)
    if (!isPropertyBagHelper(name)) for (const root of roots) kept.add(root);
  for (const roots of prototypeBags.values()) for (const root of roots) kept.add(root);
  // A bag-writing helper the program holds as a value may be called from a
  // site the module does not show.
  for (const name of storeFns)
    if (referenced.has(name)) for (const root of writes.get(name) ?? []) kept.add(root);

  // A bag-writing accessor nothing calls or references is dead whatever its
  // hierarchy keeps.
  const removed = new Set<string>();
  for (const name of writes.keys())
    if (isPropertyBagHelper(name) && !called.has(name) && !referenced.has(name)) removed.add(name);
  const dropped = new Set(
    classes
      .filter(
        (cls) =>
          cls.fields.some((field) => field.name === DYN_CLASS_PROPERTIES) &&
          !kept.has(rootOf(cls.name)),
      )
      .map((cls) => cls.name),
  );
  if (dropped.size === 0) return mod;

  const transform = {
    expr: (expr: IrExpr): IrExpr => {
      if (
        expr.kind !== "fieldGet" ||
        expr.field !== DYN_CLASS_PROPERTIES ||
        !dropped.has(expr.className)
      )
        return expr;
      const undefinedBag = dynUndefinedExpr(expr.loc);
      if (pureReceiver(expr.obj)) return undefinedBag;
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: expr.obj, loc: expr.loc }],
        result: undefinedBag,
        type: undefinedBag.type,
        loc: expr.loc,
      };
    },
    // The lazy initializer of a dropped bag creates the object an accessor
    // returns; without a slot the accessor's local still holds the object,
    // so only the store itself goes.
    stmt: (stmt: IrStmt): IrStmt => {
      if (
        stmt.kind === "fieldSet" &&
        stmt.field === DYN_CLASS_PROPERTIES &&
        dropped.has(stmt.className)
      )
        return { kind: "block", body: [], loc: stmt.loc };
      return stmt;
    },
  };
  const functions = mod.functions
    .filter((fn) => !removed.has(fn.name))
    .map((fn): IrFunction => ({ ...fn, body: transformStmtList(fn.body, transform) }));
  return {
    ...mod,
    classes: classes.map((cls): IrClassDef =>
      dropped.has(cls.name)
        ? { ...cls, fields: cls.fields.filter((field) => field.name !== DYN_CLASS_PROPERTIES) }
        : cls,
    ),
    functions,
  };
}
