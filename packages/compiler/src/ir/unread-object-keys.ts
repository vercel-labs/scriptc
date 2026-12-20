/* Whole-program elision of the unread keys of a module constant object.
 *
 * A module that exports a namespace of codecs, handlers or messages as one
 * object literal builds every entry, and with it a closure for each method,
 * even when the program reads one of them:
 *
 *   export const proto = { Message0: { encode() {}, decode() {} }, ... };
 *   proto.Message0.decode(bytes); // the other entries are never read
 *
 * The entry and everything only it names (its methods, their bodies and the
 * runtime code they reach) is linked anyway, because the store into the
 * object keeps it alive. A key of such an object is dropped when no code can
 * observe it:
 *
 * - the global is an immutable checked-dynamic module constant with exactly
 *   one store, an object literal whose keys are all string literals and
 *   whose values evaluate nothing observable (closures, literals, boxed
 *   closures and literals, and nested literals of the same kind);
 * - every read of the global is the receiver of a constant-key property read
 *   (a `%dyn.class.property` read helper, js-ic.ts, or a `dynKeyGet` with a
 *   string literal key), so the object never escapes: no enumeration, no
 *   `this` of a method call, no write and no identity can reach it;
 * - every key read names an own key of the literal, so no inherited
 *   accessor can receive the object as its receiver.
 *
 * Then the object's other keys are unobservable and their entries are
 * removed from the literal, together with the functions only those entries
 * made closures of (and the closures and jsval entries those functions
 * lift in turn) when nothing else reaches them. `__proto__` names the prototype in a literal, so
 * an object that writes or reads it is left alone. Library builds keep their
 * globals: an embedder observes them across the boundary. */
import { withoutUnreachedFunctions } from "./function-references.js";
import type { IrExpr, IrFunction, IrGlobal, IrModule, IrStmt } from "./ir.js";
import { JsIcSites } from "./js-ic.js";
import { namedOutsideFunctions } from "./named-outside-functions.js";
import {
  eachNodeOfKinds,
  type IrNodeIndex,
  type IrNodeKind,
  LOCAL_BINDING_KINDS,
} from "./node-index.js";
import { everyStmtList, transformStmtList } from "./traverse.js";

/** The nodes that name a binding, and the calls and reads that may be a
 * constant-key read of one. */
const FACT_KINDS: readonly IrNodeKind[] = [
  ...LOCAL_BINDING_KINDS,
  "varRef",
  "call",
  "dynKeyGet",
  "closure",
];

type ObjectLiteral = IrExpr & { kind: "dynObjLit" };

interface Candidate {
  /** The only store of the global, when it stores an elidable literal. */
  store: (IrStmt & { kind: "assign" | "varDecl" }) | null;
  /** The function that holds the store. */
  storeFn: string;
  /** Whether a second store or another binding node names the global. */
  spoiled: boolean;
  /** Reads of the global. */
  reads: number;
  /** Reads that are the receiver of a constant-key property read. */
  keyed: number;
  /** The keys those reads name. */
  keys: Set<string>;
}

/** Drops the entries of module constant objects that nothing reads (see
 * the file comment). `nodes`, an index of `mod`, gives the nodes the
 * analysis reads without walking the bodies. */
export function dropUnreadObjectKeys(mod: IrModule, nodes?: IrNodeIndex): IrModule {
  if (mod.lib || !mod.globals?.length) return mod;
  const candidates = new Map<string, Candidate>();
  for (const g of mod.globals)
    if (elidableGlobal(g))
      candidates.set(g.id, {
        store: null,
        storeFn: "",
        spoiled: false,
        reads: 0,
        keyed: 0,
        keys: new Set(),
      });
  if (candidates.size === 0) return mod;

  const sites = new JsIcSites(mod);
  const keyedRead = (receiver: IrExpr | undefined, key: string): void => {
    if (receiver?.kind !== "varRef") return;
    const candidate = candidates.get(receiver.localId);
    if (candidate === undefined) return;
    candidate.keyed++;
    candidate.keys.add(key);
  };
  const scan = nodes?.scan(FACT_KINDS);
  for (const fn of mod.functions)
    eachNodeOfKinds(fn, scan, (node) => {
      switch (node.kind) {
        case "varRef": {
          const candidate = candidates.get(node.localId);
          if (candidate !== undefined) candidate.reads++;
          break;
        }
        case "call": {
          if (node.args.length !== 1) break;
          const site = sites.site(node.callee);
          if (site?.kind === "get") keyedRead(node.args[0], site.key);
          break;
        }
        case "dynKeyGet":
          if (node.key.kind === "strLit" && node.optional !== true)
            keyedRead(node.value, node.key.value);
          break;
        case "closure":
          for (const id of node.captures) {
            const candidate = candidates.get(id);
            if (candidate !== undefined) candidate.spoiled = true;
          }
          break;
        default: {
          if (!("localId" in node)) break;
          const candidate = candidates.get(node.localId);
          if (candidate === undefined) break;
          if (
            candidate.store === null &&
            (node.kind === "assign" || node.kind === "varDecl") &&
            elidableLiteral(storedValue(node))
          ) {
            candidate.store = node;
            candidate.storeFn = fn.name;
          } else candidate.spoiled = true;
        }
      }
    });

  // The rewrites the candidate's own literal and reads allow, before the
  // module's class metadata decides whether anything outside the bodies names
  // it. Collecting them first lets one scan of that metadata answer for all
  // of them; asking per candidate made the walk quadratic in module constants.
  const rewrites: {
    id: string;
    store: IrStmt & { kind: "assign" | "varDecl" };
    storeFn: string;
    keys: ReadonlySet<string>;
  }[] = [];
  for (const [id, candidate] of candidates) {
    const { store } = candidate;
    if (store === null || candidate.spoiled || candidate.reads !== candidate.keyed) continue;
    const literal = storedValue(store) as ObjectLiteral;
    const own = new Set(literal.fields!.map((field) => (field.key as { value: string }).value));
    if (candidate.keys.has("__proto__")) continue;
    if (![...candidate.keys].every((key) => own.has(key))) continue;
    if (own.size === candidate.keys.size) continue;
    rewrites.push({ id, store, storeFn: candidate.storeFn, keys: candidate.keys });
  }
  if (rewrites.length === 0) return mod;

  // The stores to rewrite, each with the keys its literal keeps.
  const kept = new Map<IrStmt, ReadonlySet<string>>();
  const owners = new Set<string>();
  const named = namedOutsideFunctions(mod, new Set(rewrites.map((rewrite) => rewrite.id)));
  for (const { id, store, storeFn, keys } of rewrites) {
    if (named.has(id)) continue;
    kept.set(store, keys);
    owners.add(storeFn);
  }
  if (kept.size === 0) return mod;

  // The functions the dropped entries make closures of.
  const dropped = new Set<string>();
  const prune = (stmt: IrStmt): IrStmt => {
    const keys = kept.get(stmt);
    if (keys === undefined || (stmt.kind !== "assign" && stmt.kind !== "varDecl")) return stmt;
    const literal = storedValue(stmt) as ObjectLiteral;
    const fields: typeof literal.fields = [];
    for (const field of literal.fields!)
      if (keys.has((field.key as { value: string }).value)) fields.push(field);
      else closureTargets(field.value, dropped);
    const value: ObjectLiteral = { ...literal, fields };
    return stmt.kind === "assign" ? { ...stmt, value } : { ...stmt, init: value };
  };
  const functions = mod.functions.map((fn): IrFunction => {
    if (!owners.has(fn.name)) return fn;
    return { ...fn, body: transformStmtList(fn.body, { stmt: prune, expr: (e) => e }) };
  });
  return withoutUnreachedFunctions({ ...mod, functions }, liftedFrom(functions, dropped));
}

/** Adds the functions the closures of an inert value make to `out`. */
function closureTargets(value: IrExpr, out: Set<string>): void {
  if (value.kind === "closure") out.add(value.fnName);
  else if (value.kind === "dynFrom") closureTargets(value.value, out);
  else if (value.kind === "dynObjLit")
    for (const field of value.fields ?? []) closureTargets(field.value, out);
}

/** `roots` with the functions they lift: the functions of the closures
 * their bodies make and their jsval entries, transitively. Only these may
 * be removed with the entries that made them, and only when nothing else
 * reaches them (withoutUnreachedFunctions). */
function liftedFrom(functions: readonly IrFunction[], roots: ReadonlySet<string>): Set<string> {
  const byName = new Map(functions.map((fn) => [fn.name, fn]));
  const lifted = new Set<string>();
  const pending = [...roots];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (lifted.has(name)) continue;
    const fn = byName.get(name);
    if (fn === undefined) continue;
    lifted.add(name);
    if (fn.jsEntry !== undefined) pending.push(fn.jsEntry);
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (expr) => {
        if (expr.kind === "closure") pending.push(expr.fnName);
        return true;
      },
    });
  }
  return lifted;
}

/** A module constant of the checked-dynamic tier that the program names. */
function elidableGlobal(g: IrGlobal): boolean {
  return !g.mutable && g.source !== undefined && g.initFlag === undefined && g.type.kind === "dyn";
}

function storedValue(store: IrStmt & { kind: "assign" | "varDecl" }): IrExpr | null {
  return store.kind === "assign" ? store.value : store.init;
}

/** An object literal whose keys are string literals other than `__proto__`
 * and whose values evaluate nothing observable. */
function elidableLiteral(value: IrExpr | null): value is ObjectLiteral {
  if (value?.kind !== "dynObjLit" || value.fields === undefined || value.fields.length === 0)
    return false;
  return value.fields.every(
    (field) =>
      field.key.kind === "strLit" && field.key.value !== "__proto__" && inertValue(field.value),
  );
}

/** A value whose evaluation runs no code, reads no binding and cannot
 * throw: dropping it changes nothing but the object that holds it. */
function inertValue(value: IrExpr): boolean {
  switch (value.kind) {
    case "numLit":
    case "boolLit":
    case "strLit":
    case "unitLit":
    case "closure":
      return true;
    case "dynFrom":
      return inertValue(value.value);
    case "dynObjLit":
      return (value.fields ?? []).every(
        (field) =>
          field.key.kind === "strLit" && field.key.value !== "__proto__" && inertValue(field.value),
      );
    default:
      return false;
  }
}
