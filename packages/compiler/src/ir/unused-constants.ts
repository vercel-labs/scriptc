import type { IrFunction, IrGlobal, IrModule, IrStmt } from "./ir.js";
import {
  eachNodeOfKinds,
  type IrNodeIndex,
  type IrNodeKind,
  LOCAL_BINDING_KINDS,
} from "./node-index.js";
import { everyStmtList, transformStmtList } from "./traverse.js";

/** The nodes that name a binding. */
const BINDING_KINDS: readonly IrNodeKind[] = [...LOCAL_BINDING_KINDS, "varRef"];

/** Drops module constants nothing reads, and the module initializers that
 * only guarded them.
 *
 * A primitive `const` global whose reads the program folded into the
 * literals they hold (constant-globals.ts) has no reader left. Its storage
 * and the module initializer's store of it are unobservable, so both are
 * dropped: the initializer then holds only its run-once guard, and a module
 * with no other top-level code loses that initializer and its guard too.
 * Guards and calls are compiler-owned, so no source code can name a function
 * this removes. Library builds keep their globals: an embedder observes them
 * across the boundary. */
export function dropUnusedConstantGlobals(mod: IrModule, nodes?: IrNodeIndex): IrModule {
  if (mod.lib || !mod.globals?.length) return mod;
  const candidates = new Map<string, IrGlobal>();
  for (const g of mod.globals)
    if (
      !g.mutable &&
      g.source !== undefined &&
      g.tdz !== true &&
      g.initFlag === undefined &&
      (g.type.kind === "f64" || g.type.kind === "bool" || g.type.kind === "string")
    )
      candidates.set(g.id, g);
  if (candidates.size === 0) return mod;

  const reads = new Set<string>();
  const stores = new Map<string, boolean>();
  const scan = nodes?.scan(BINDING_KINDS);
  for (const fn of mod.functions)
    eachNodeOfKinds(fn, scan, (node) => {
      if (node.kind === "varRef") {
        if (candidates.has(node.localId)) reads.add(node.localId);
      } else if (node.kind === "assign" || node.kind === "varDecl") {
        if (candidates.has(node.localId))
          stores.set(node.localId, (stores.get(node.localId) ?? true) && literalStore(node));
      }
    });

  const dropped = new Set<string>();
  for (const id of candidates.keys())
    if (!reads.has(id) && stores.get(id) !== false && !namedOutsideFunctions(mod, id))
      dropped.add(id);
  if (dropped.size === 0) return mod;

  const prune = (stmt: IrStmt): IrStmt =>
    (stmt.kind === "assign" || stmt.kind === "varDecl") && dropped.has(stmt.localId)
      ? { kind: "block", body: [], loc: stmt.loc }
      : stmt;
  let functions = mod.functions.map((fn): IrFunction => {
    if (!mentions(fn.body, dropped)) return fn;
    return { ...fn, body: transformStmtList(fn.body, { stmt: prune, expr: (e) => e }) };
  });

  const emptyInits = emptyInitializers(functions);
  const guards = new Set<string>();
  for (const fn of functions) {
    if (!emptyInits.has(fn.name)) continue;
    const guard = guardOf(fn);
    if (guard !== null) guards.add(guard);
  }
  if (emptyInits.size > 0) {
    functions = functions
      .filter((fn) => !emptyInits.has(fn.name))
      .map((fn): IrFunction => {
        if (!mentionsCall(fn.body, emptyInits)) return fn;
        return {
          ...fn,
          body: transformStmtList(fn.body, {
            stmt: (s): IrStmt =>
              s.kind === "exprStmt" && s.expr.kind === "call" && emptyInits.has(s.expr.callee)
                ? { kind: "block", body: [], loc: s.loc }
                : s,
            expr: (e) => e,
          }),
        };
      });
  }

  const globals = mod.globals.filter((g) => !dropped.has(g.id) && !guards.has(g.id));
  return { ...mod, functions, globals };
}

/** A store whose value is a literal: dropping it with the global it fills
 * evaluates nothing. */
function literalStore(store: IrStmt & { kind: "assign" | "varDecl" }): boolean {
  const value = store.kind === "assign" ? store.value : store.init;
  if (value === null) return true;
  return value.kind === "numLit" || value.kind === "boolLit" || value.kind === "strLit";
}

/** Whether `id` is named by class metadata or a verified contract, which
 * the function walk does not visit. */
function namedOutsideFunctions(mod: IrModule, id: string): boolean {
  for (const cls of mod.classes ?? []) {
    if (cls.baseValueGlobal === id) return true;
    for (const field of cls.symbolFields ?? [])
      if ("globalId" in field && field.globalId === id) return true;
  }
  const contracts = mod.contracts;
  if (contracts?.immortalGlobals?.includes(id)) return true;
  const needle = `\0${id}`;
  if (contracts?.int32Locals?.some((entry) => entry.includes(needle))) return true;
  if (contracts?.int32Elements?.some((entry) => entry.includes(needle))) return true;
  return false;
}

/** Whether a statement list names a dropped global. */
function mentions(body: readonly IrStmt[], dropped: ReadonlySet<string>): boolean {
  let found = false;
  everyStmtList(body as IrStmt[], {
    stmt: (stmt) => {
      if ((stmt.kind === "assign" || stmt.kind === "varDecl") && dropped.has(stmt.localId)) {
        found = true;
        return false;
      }
      return true;
    },
    expr: (expr) => {
      if (expr.kind === "varRef" && dropped.has(expr.localId)) {
        found = true;
        return false;
      }
      return true;
    },
  });
  return found;
}

/** Whether a statement list calls one of `names`. */
function mentionsCall(body: readonly IrStmt[], names: ReadonlySet<string>): boolean {
  let found = false;
  everyStmtList(body as IrStmt[], {
    stmt: () => true,
    expr: (expr) => {
      if (expr.kind === "call" && names.has(expr.callee)) {
        found = true;
        return false;
      }
      return true;
    },
  });
  return found;
}

/** The loaded flag a module initializer's run-once guard tests. */
function guardOf(fn: IrFunction): string | null {
  const check = fn.body[0];
  if (
    check?.kind === "if" &&
    check.cond.kind === "varRef" &&
    check.else_ === null &&
    check.then.length === 1 &&
    check.then[0]?.kind === "return" &&
    check.then[0].value === null
  )
    return check.cond.localId;
  return null;
}

/** Module initializers whose body is only the run-once guard. */
function emptyInitializers(functions: readonly IrFunction[]): Set<string> {
  const empty = new Set<string>();
  for (const fn of functions) {
    if (!fn.name.startsWith("%init.")) continue;
    if (fn.async || fn.generator || (fn.captures?.length ?? 0) > 0) continue;
    const guard = guardOf(fn);
    if (guard === null) continue;
    const set = fn.body[1];
    if (
      set?.kind !== "assign" ||
      set.localId !== guard ||
      set.value.kind !== "boolLit" ||
      !set.value.value
    )
      continue;
    let onlyGuard = true;
    for (let i = 2; i < fn.body.length; i++) {
      const stmt = fn.body[i]!;
      if (stmt.kind === "block" && stmt.body.length === 0) continue;
      onlyGuard = false;
      break;
    }
    if (onlyGuard) empty.add(fn.name);
  }
  return empty;
}
