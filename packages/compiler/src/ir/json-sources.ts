/* Which JSON.stringify arguments can carry a kept record source.
 *
 * A record converted from a checked-dynamic value (JSON.parse results, any
 * values) keeps its source object's undeclared keys beside the record
 * (record-sources.ts), and JSON.stringify consults that source first
 * (scr_jb_try_record_source). A value built by the program itself can never
 * carry one, so its writer needs no source branch — and no dyn JSON walker,
 * which is a large part of a JSON-heavy executable.
 *
 * This pass answers, for one expression, whether a record that kept a source
 * can reach it: the producers are checked conversions, JSON.parse, the
 * record-source copy calls and anything untyped; construction (literals of
 * unsourced members), primitive operations, and field/index reads of
 * non-source-capable members are not. Module calls use a parameterized
 * may-summary (a sourced argument can reach a return), and a function used as
 * a value has its parameters treated as sourced because untyped callers can
 * pass anything. Everything unhandled answers `true`, so a gap can only keep
 * a source branch, never drop one. */
import type { IrExpr, IrModule, IrRecordShape, IrStmt, IrType, IrUnionDef } from "./ir.js";
import { everyExprChild, everyModuleNode, everyStmtChild } from "./traverse.js";

/** Closed declared-field record layouts the checked record builder can keep
 * an undeclared-key source for (the backend's record-sources.ts rule). */
export function shapeMayKeepSource(shape: IrRecordShape): boolean {
  return !shape.tuple && shape.indexValue === undefined && shape.fields.length > 0;
}

export interface JsonSourceTaint {
  /** Locals (parameters included) that can hold a source-capable value. */
  readonly local: Map<string, Set<string>>;
  /** Module globals that can. */
  readonly global: Set<string>;
  /** Functions that can return one. */
  readonly returns: Set<string>;
  /** Parameter positions a call site passes a sourced value to. */
  readonly params: Map<string, Set<number>>;
  /** Functions whose parameters can receive untyped values (used as values). */
  readonly forced: Set<string>;
  /** Whether any source-capable value is stored, boxed, captured, thrown or
   * passed to a call anywhere in the module. Aliasing means a container the
   * analysis sees as source-free could receive a sourced value through
   * another name, so a source-free writer is used only when no such store
   * exists at all. */
  hasSourcedStore: boolean;
  /** Whether any surface reads a sourced value: JSON.stringify's value,
   * a record-source test/view, or console/inspect. A module with neither an
   * observation nor a store cannot observe a kept source at all. */
  observedSource: boolean;
  readonly records: ReadonlyMap<string, IrRecordShape>;
  readonly unions: ReadonlyMap<string, IrUnionDef>;
}

/** Whether a value of `t` can hold a record that kept a source. */
export function typeMayCarrySource(
  t: IrType,
  taint: JsonSourceTaint,
  seen: Set<string> = new Set(),
): boolean {
  switch (t.kind) {
    case "record": {
      const shape = taint.records.get(t.shapeId);
      if (shape === undefined) return true;
      if (shapeMayKeepSource(shape)) return true;
      // A tuple or an index-signature record keeps no source of its own, but
      // its members can be records that do (a parsed record placed in a
      // tuple, an index value). The writer branch must survive for them. A
      // recursive type visits a shape twice: answer source-capable then.
      if (seen.has(t.shapeId)) return true;
      seen.add(t.shapeId);
      if (shape.fields.some((field) => typeMayCarrySource(field.type, taint, seen))) return true;
      return shape.indexValue !== undefined && typeMayCarrySource(shape.indexValue, taint, seen);
    }
    case "array":
      return typeMayCarrySource(t.elem, taint, seen);
    case "union": {
      if (seen.has(t.unionId)) return true;
      seen.add(t.unionId);
      return (taint.unions.get(t.unionId)?.arms ?? []).some((arm) =>
        typeMayCarrySource(arm, taint, seen),
      );
    }
    case "promise":
      return typeMayCarrySource(t.inner, taint, seen);
    case "set":
      return typeMayCarrySource(t.elem, taint, seen);
    case "map":
      return typeMayCarrySource(t.value, taint, seen) || typeMayCarrySource(t.key, taint, seen);
    // A checked-dynamic (and jsval) value can be anything; class instances,
    // class values and module namespaces can hold records in fields or
    // methods. Conservatively source-capable.
    case "dyn":
    case "jsval":
    case "object":
    case "classval":
    case "moduleNs":
      return true;
    default:
      return false;
  }
}

function local(taint: JsonSourceTaint, fn: string, id: string): boolean {
  return taint.local.get(fn)?.has(id) === true;
}

/** Whether a value of this parameter list is available untyped. */
function paramsForced(taint: JsonSourceTaint, fn: string): boolean {
  return taint.forced.has(fn);
}

export function exprHasSource(e: IrExpr, fn: string, taint: JsonSourceTaint): boolean {
  const capable = (t: IrType): boolean => typeMayCarrySource(t, taint);
  switch (e.kind) {
    case "varRef":
      return local(taint, fn, e.localId) || taint.global.has(e.localId);
    case "numLit":
    case "strLit":
    case "boolLit":
    case "unitLit":
    case "moduleNsRef":
    case "closure":
      return false;
    case "arrayLit":
      return e.elems.some((item) => exprHasSource(item, fn, taint));
    case "recordLit":
      return e.fields.some((field) => exprHasSource(field.value, fn, taint));
    case "recordClone":
      return (
        exprHasSource(e.source, fn, taint) ||
        e.overrides.some((field) => exprHasSource(field.value, fn, taint))
      );
    case "dynCheck":
      return capable(e.type);
    case "dynFrom":
      return true;
    case "libCall":
      if (e.fn === "json.parse") return true;
      if (e.fn.startsWith("record.source") && e.fn !== "record.sourceHas") return true;
      if (!capable(e.type)) return false;
      // A runtime call can only carry a source in from a sourced argument;
      // a source the runtime fabricates from outside data is a checked
      // conversion the module emits, or a store the module-level check sees.
      return e.args.some((arg) => exprHasSource(arg, fn, taint));
    case "call":
      if (taint.returns.has(e.callee)) return true;
      if (!capable(e.type)) return false;
      return e.args.some((arg) => exprHasSource(arg, fn, taint));
    case "callValue":
      if (!capable(e.type)) return false;
      if (e.args.some((arg) => exprHasSource(arg, fn, taint))) return true;
      if (e.callee.kind === "closure") return taint.returns.has(e.callee.fnName);
      return true;
    case "recordGet":
    case "recordKeyGet":
    case "fieldGet":
      if (!capable(e.type)) return false;
      return exprHasSource(e.obj, fn, taint);
    case "arrIntrinsic":
      if (!capable(e.type)) return false;
      return (
        exprHasSource(e.receiver, fn, taint) || e.args.some((arg) => exprHasSource(arg, fn, taint))
      );
    case "new":
      // A fresh instance carries a source only through a source it was
      // given; an instance the constructor fills with a source is caught by
      // the module's sourced-store check.
      return e.args.some((arg) => exprHasSource(arg, fn, taint));
    case "ternary":
      return exprHasSource(e.then, fn, taint) || exprHasSource(e.else_, fn, taint);
    case "logical":
      return exprHasSource(e.left, fn, taint) || exprHasSource(e.right, fn, taint);
    case "seqExpr":
      return exprHasSource(e.result, fn, taint);
    case "assignExpr":
      if (exprHasSource(e.value, fn, taint)) {
        if (e.localId.startsWith("%g.")) taint.global.add(e.localId);
        else addLocal(taint, fn, e.localId);
      }
      return exprHasSource(e.value, fn, taint);
    default:
      // Primitive results can carry nothing; anything else keeps the
      // branch rather than risk dropping a source.
      return capable(e.type);
  }
}

function addLocal(taint: JsonSourceTaint, fn: string, id: string): boolean {
  let set = taint.local.get(fn);
  if (set === undefined) taint.local.set(fn, (set = new Set()));
  if (set.has(id)) return false;
  set.add(id);
  return true;
}

function addParam(taint: JsonSourceTaint, fn: string, index: number): boolean {
  let set = taint.params.get(fn);
  if (set === undefined) taint.params.set(fn, (set = new Set()));
  if (set.has(index)) return false;
  set.add(index);
  return true;
}

/** Receiver of a container mutation, when it is a plain local. */
function receiverLocal(e: IrExpr): string | null {
  if (e.kind === "varRef") return e.localId;
  return null;
}

const MUTATING_ARR = new Set([
  "push",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

function walkStmt(fn: string, s: IrStmt, taint: JsonSourceTaint, changed: () => void): void {
  switch (s.kind) {
    case "varDecl":
      if (s.init !== null && exprHasSource(s.init, fn, taint))
        if (addLocal(taint, fn, s.localId)) changed();
      break;
    case "assign":
      if (exprHasSource(s.value, fn, taint)) {
        if (s.localId.startsWith("%g.")) {
          if (!taint.global.has(s.localId)) {
            taint.global.add(s.localId);
            changed();
          }
        } else if (addLocal(taint, fn, s.localId)) changed();
      }
      break;
    case "return":
      if (s.value !== null && exprHasSource(s.value, fn, taint))
        if (!taint.returns.has(fn)) {
          taint.returns.add(fn);
          changed();
        }
      break;
    case "arraySet":
      // A parsed record stored through an array index: the array can now
      // hold a kept source, whichever name reaches it later.
      if (exprHasSource(s.value, fn, taint)) {
        taint.hasSourcedStore = true;
        const id = receiverLocal(s.arr);
        if (id !== null && addLocal(taint, fn, id)) changed();
      }
      break;
    case "recordSet":
    case "recordKeySet":
    case "fieldSet": {
      if (exprHasSource(s.value, fn, taint)) {
        taint.hasSourcedStore = true;
        const id = receiverLocal(s.obj);
        if (id !== null && addLocal(taint, fn, id)) changed();
      }
      break;
    }
    case "throw":
      if (s.value !== null && exprHasSource(s.value, fn, taint)) taint.hasSourcedStore = true;
      break;
    default:
      break;
  }
  /* everyStmtChild hands each child expression to the callback without
   * descending into it; the callback must walk that expression's own
   * children, or a nested JSON.stringify (inside console.log) is missed. */
  const onExpr = (e: IrExpr): boolean => {
    visitExpr(fn, e, taint, changed);
    return everyExprChild(e, onExpr, onStmt);
  };
  const onStmt = (child: IrStmt): boolean => {
    walkStmt(fn, child, taint, changed);
    return true;
  };
  everyStmtChild(s, onExpr, onStmt);
}

function visitExpr(fn: string, e: IrExpr, taint: JsonSourceTaint, changed: () => void): void {
  switch (e.kind) {
    case "call":
      e.args.forEach((arg, index) => {
        if (exprHasSource(arg, fn, taint)) {
          taint.hasSourcedStore = true;
          if (addParam(taint, e.callee, index)) changed();
        }
      });
      break;
    case "callValue": {
      const callee = e.callee;
      e.args.forEach((arg, index) => {
        if (exprHasSource(arg, fn, taint)) {
          taint.hasSourcedStore = true;
          if (callee.kind === "closure" && addParam(taint, callee.fnName, index)) changed();
        }
      });
      break;
    }
    case "closure":
      if (!taint.forced.has(e.fnName)) {
        taint.forced.add(e.fnName);
        changed();
      }
      for (const capture of e.captures) if (local(taint, fn, capture)) taint.hasSourcedStore = true;
      break;
    case "libCall":
      if (e.fn.startsWith("record.source") && e.args.some((arg) => exprHasSource(arg, fn, taint)))
        taint.observedSource = true;
      if (
        e.fn !== "json.parse" &&
        !e.fn.startsWith("record.source") &&
        e.args.some((arg) => exprHasSource(arg, fn, taint))
      )
        taint.hasSourcedStore = true;
      break;
    case "dynFrom":
      if (exprHasSource(e.value, fn, taint)) {
        taint.hasSourcedStore = true;
        taint.observedSource = true;
      }
      break;
    case "jsonStringify":
      if (exprHasSource(e.value, fn, taint)) taint.observedSource = true;
      break;
    case "intrinsic":
      if (e.args.some((arg) => exprHasSource(arg, fn, taint))) taint.observedSource = true;
      break;
    case "arrayLit":
      if (e.elems.some((item) => exprHasSource(item, fn, taint))) taint.hasSourcedStore = true;
      break;
    case "recordLit":
      if (e.fields.some((field) => exprHasSource(field.value, fn, taint)))
        taint.hasSourcedStore = true;
      break;
    case "recordClone":
      if (
        exprHasSource(e.source, fn, taint) ||
        e.overrides.some((field) => exprHasSource(field.value, fn, taint))
      )
        taint.hasSourcedStore = true;
      break;
    case "arrIntrinsic":
      if (MUTATING_ARR.has(e.method) && e.args.some((arg) => exprHasSource(arg, fn, taint))) {
        // A mutator on an aliased array can store the source anywhere the
        // alias reaches: no source-free writer for the module.
        taint.hasSourcedStore = true;
        const id = receiverLocal(e.receiver);
        if (id !== null && addLocal(taint, fn, id)) changed();
      }
      break;
    case "assignExpr":
      if (exprHasSource(e.value, fn, taint)) {
        if (e.localId.startsWith("%g.")) {
          if (!taint.global.has(e.localId)) {
            taint.global.add(e.localId);
            changed();
          }
        } else if (addLocal(taint, fn, e.localId)) changed();
      }
      break;
    default:
      break;
  }
}

export function computeJsonSourceTaint(mod: IrModule): JsonSourceTaint {
  const records = new Map(mod.records?.map((shape) => [shape.id, shape]) ?? []);
  const unions = new Map(mod.unions?.map((def) => [def.id, def]) ?? []);
  const taint: JsonSourceTaint = {
    local: new Map(),
    global: new Set(),
    returns: new Set(),
    params: new Map(),
    forced: new Set(),
    hasSourcedStore: false,
    observedSource: false,
    records,
    unions,
  };
  const byName = new Map(mod.functions.map((fn) => [fn.name, fn]));
  // A module this large (the self-hosted compiler) is not worth a
  // whole-function fixpoint here: keep every source branch (sound, no
  // optimization) and leave the pass out of its compile budget.
  if (mod.functions.length > 4000) {
    taint.hasSourcedStore = true;
    return taint;
  }
  let changed = true;
  let rounds = 0;
  let converged = false;
  while (changed && rounds++ < 40) {
    changed = false;
    if (rounds === 40) break;
    const mark = (): void => {
      changed = true;
    };
    for (const fn of mod.functions) {
      // A forced function's parameters arrive untyped.
      if (paramsForced(taint, fn.name))
        for (const param of fn.params) if (addLocal(taint, fn.name, param.localId)) changed = true;
      const paramSet = taint.params.get(fn.name);
      if (paramSet !== undefined)
        for (const index of paramSet) {
          const param = fn.params[index];
          if (param !== undefined && addLocal(taint, fn.name, param.localId)) changed = true;
        }
      for (const stmt of fn.body) walkStmt(fn.name, stmt, taint, mark);
    }
    void byName;
    if (!changed) converged = true;
  }
  // A fixpoint this pass did not reach leaves taint possibly missing; keep
  // the source branches everywhere (sound, no optimization).
  if (!converged) taint.hasSourcedStore = true;
  return taint;
}

/** Whether nothing in the module can observe a kept record source: no state
 * holds one, no surface reads one, and none is linked. A module like this can
 * use the runtime pack's no-kept-source scr_json variant and source-free JSON
 * writers; its kept-source code is dead. */
/** Whether the module calls JSON.parse at all. Only such a program can select
 * the plan's no-kept-source parse build; a program with no parse keeps the
 * default. */
export function moduleHasJsonParse(mod: IrModule): boolean {
  let found = false;
  everyModuleNode(mod, {
    expr: (e) => {
      if (e.kind === "libCall" && e.fn === "json.parse") found = true;
      return !found;
    },
    stmt: () => true,
    type: () => true,
  });
  return found;
}

export function jsonSourcesUnobservable(mod: IrModule): boolean {
  if (mod.functions.length > 4000) return false;
  if (mod.recordSourcesFolded !== undefined) return true;
  // Record links and weak-collection keys share the dispose bookkeeping
  // with kept sources; leave the source machinery in place for them.
  if ((mod.recordLinks?.length ?? 0) > 0) return false;
  if ((mod.weakKeys?.length ?? 0) > 0) return false;
  let creator = false;
  everyModuleNode(mod, {
    expr: (e) => {
      if (e.kind === "dynCheck") creator = true;
      else if (
        e.kind === "libCall" &&
        (e.fn === "json.parse" || (e.fn.startsWith("record.source") && e.fn !== "record.sourceHas"))
      )
        creator = true;
      return !creator;
    },
    stmt: () => true,
    type: () => true,
  });
  if (!creator) return true;
  const taint = computeJsonSourceTaint(mod);
  return !taint.hasSourcedStore && !taint.observedSource;
}
