/* Drop the initializer of a module nothing uses.
 *
 * A module's top-level code runs when something imports it, whether or not
 * the program then reads what it built. When every name the module exports
 * is unused, and its own top-level statements only compute on its own
 * module-local state (no output, no input, no call into other code, and no
 * way to throw), running that code is unobservable. The module then costs
 * what a pure module costs: its initializer, its run-once guard, its globals
 * and its exception frame go away.
 *
 * The module's *loads* are not its own code. Its import header calls the
 * initializers of the modules it imports, and those calls must still happen
 * in the same order even when the importing module's body is gone. Dropping
 * an initializer therefore splices its load calls into every place that
 * called it, recursively for loads of modules that are dropped too.
 *
 * Conservative by construction: an initializer that may print, reach a
 * global, call out, allocate through a constructor, loop, throw, await or
 * run in a module cycle stays exactly where it is. The pass returns the
 * module unchanged when nothing qualifies, so a program whose modules are
 * all used compiles to the same code. SCRIPTC_UNUSED_INITS_TRACE=1 prints
 * every dropped initializer at build time. */
import { type IrExpr, type IrFunction, type IrModule, type IrStmt } from "../ir/ir.js";
import { everyExprChild, everyStmtChild, everyStmtList } from "../ir/traverse.js";
import { computeMayThrow } from "./may-throw.js";
import {
  CLOSED_EXPRS,
  CLOSED_LIB_FNS,
  OPEN_STR_METHODS,
  initializerShape,
  initCall,
  loadsFirst,
} from "./lazy-initializers.js";

/** A walk with no skipped keys. */
const EMPTY_KEYS: ReadonlySet<string> = new Set();

/** Top-level statements an unused initializer may run: straight-line
 * movement of values between locals, its own module globals and objects it
 * itself builds. Loops are left out (a loop can fail to terminate), as are
 * throw/try forms (an error is observable) and every effect kind. Element
 * and field writes are left out too: their target may be an object another
 * module exported, and mutating that is observable. */
const INERT_STMTS: ReadonlySet<IrStmt["kind"]> = new Set<IrStmt["kind"]>([
  "varDecl",
  "assign",
  "exprStmt",
  "if",
  "block",
  "return",
  "bytesSet",
]);

/** Expressions that mutate storage a foreign value may reach. Direct
 * assignment through a module-local binding is checked in inertExpr; these
 * act on a receiver expression, which the pass does not trace. */
const MUTATING_EXPRS: ReadonlySet<IrExpr["kind"]> = new Set<IrExpr["kind"]>([
  "fieldIncDec",
  "arrIntrinsic",
  "mapIntrinsic",
  "setIntrinsic",
  // A match resets the receiver regex's lastIndex, which another module
  // may read.
  "regexIntrinsic",
]);

/** `%init.N`'s module file, or null for a function that is not a module
 * initializer. */
function isModuleInit(name: string): boolean {
  return name.startsWith("%init.");
}

interface ModuleView {
  file: string;
  init: IrFunction;
  /** The initializer's body behind the guard, with its loads included. */
  inner: IrStmt[];
  guard: string;
  /** Function names and globals of the module (its initializer excluded). */
  functions: Set<string>;
  globals: Set<string>;
  classes: Set<string>;
  /** The `%g.<tag>.` prefix of the module's module globals. */
  globalPrefix: string | null;
}

function globalPrefixOf(id: string): string | null {
  // "%g.m123.%loaded" -> "%g.m123."; "%g.e.inst" -> "%g.e."
  if (!id.startsWith("%g.")) return null;
  const dot = id.indexOf(".", 3);
  return dot < 0 ? null : id.slice(0, dot + 1);
}

/** Function names an initializer body loads, in order. */
function loadOf(stmt: IrStmt): string | null {
  return initCall(stmt);
}

export function dropUnusedModuleInitializers(mod: IrModule): IrModule {
  if (mod.lib !== undefined || mod.workers === true) return mod;
  const functions = mod.functions;
  if (functions.length === 0) return mod;
  const byName = new Map(functions.map((fn) => [fn.name, fn]));
  const globals = mod.globals ?? [];
  const globalsById = new Map(globals.map((g) => [g.id, g]));
  const entry = byName.get(mod.entry);
  const entryFile = entry?.loc.file;

  // Every module initializer with the plain run-once guard. The entry's has
  // no guard and the error-recording form (a re-loadable module) is left
  // alone.
  interface Candidate {
    fn: IrFunction;
    view: ModuleView;
  }
  const candidates = new Map<string, Candidate>();
  const views = new Map<string, ModuleView>();
  for (const fn of functions) {
    if (!isModuleInit(fn.name) || fn.loc.file === entryFile) continue;
    const shape = initializerShape(fn, globalsById);
    if (shape === null || shape.record !== null || !loadsFirst(shape.inner)) continue;
    const file = fn.loc.file;
    // A class definition outlives its module's functions in the IR: the
    // emitter builds its vtable and helpers from the member functions it
    // names. Keep a module that declares a class rather than leave a class
    // whose members are gone.
    if ((mod.classes ?? []).some((cls) => cls.loc.file === file && cls.runtime !== true)) continue;
    const prefix = globalPrefixOf(shape.guard);
    if (views.has(file)) continue;
    const view: ModuleView = {
      file,
      init: fn,
      inner: [...shape.inner],
      guard: shape.guard,
      functions: new Set(
        functions.filter((f) => f.loc.file === file && f !== fn).map((f) => f.name),
      ),
      globals: new Set(
        globals
          .filter(
            (g) =>
              g.source?.loc.file === file ||
              (prefix !== null && g.id.startsWith(prefix) && g.id !== shape.guard),
          )
          .map((g) => g.id),
      ),
      classes: new Set(
        (mod.classes ?? []).filter((cls) => cls.loc?.file === file).map((cls) => cls.name),
      ),
      globalPrefix: prefix,
    };
    // A CommonJS module's initializer registers its exports object: its
    // body is not a closed computation, whatever the statements look like.
    if (globals.some((g) => view.globals.has(g.id) && cjsBookkeeping(g.name))) continue;
    views.set(file, view);
    candidates.set(fn.name, { fn, view });
  }

  const initCallers = new Map<string, Set<string>>();
  const nestedCalls = new Set<string>();
  for (const fn of functions) {
    const bare = new Map<string, number>();
    for (const stmt of fn.body) {
      const callee = loadOf(stmt);
      if (callee === null) continue;
      bare.set(callee, (bare.get(callee) ?? 0) + 1);
      let callers = initCallers.get(callee);
      if (!callers) initCallers.set(callee, (callers = new Set()));
      callers.add(fn.name);
    }
    // Any call of an initializer beyond the bare statement calls above
    // (inside an expression, a branch or a loop) is a load the splice
    // cannot stand in for.
    const seen = new Map<string, number>();
    everyStmtList(fn.body, {
      expr: (node) => {
        if (node.kind === "call" && isModuleInit(node.callee))
          seen.set(node.callee, (seen.get(node.callee) ?? 0) + 1);
        return true;
      },
      stmt: () => true,
    });
    for (const [callee, count] of seen)
      if (count > (bare.get(callee) ?? 0)) nestedCalls.add(callee);
  }

  // An initializer is worth considering only when every caller is a module
  // initializer of its own (an import header), not `%main` (a fork target)
  // or a function that loads it dynamically.
  for (const [name] of [...candidates]) {
    if (nestedCalls.has(name)) {
      candidates.delete(name);
      continue;
    }
    const callers = initCallers.get(name);
    if (callers === undefined || callers.size === 0) {
      candidates.delete(name);
      continue;
    }
    for (const caller of callers)
      if (!isModuleInit(caller) || caller === "%init.0") {
        candidates.delete(name);
        break;
      }
  }

  // Closedness of each candidate's own statements, on its own module's
  // state. Function calls are followed into the module's own functions.
  const pureMemo = new Map<string, boolean>();
  const ownedGlobalsMemo = new Map<string, ReadonlySet<string>>();
  const mkCheckers = (view: ModuleView, keptReads?: ReadonlySet<string>) => {
    const reached = new Set<string>();
    const reads = (id: string): boolean => {
      const g = globalsById.get(id);
      if (g === undefined) return true; // a local
      if (view.globals.has(id)) return true;
      return g.tdz !== true && g.initFlag === undefined;
    };
    const writes = (id: string): boolean => {
      const g = globalsById.get(id);
      if (g === undefined) return true; // a local
      // A write to this module's own state is private only when nothing the
      // strip KEEPS still reads it: a helper's flag that a kept handler reads
      // must not be dropped, or the handler sees the uninitialized value.
      if (keptReads?.has(id) === true) return false;
      return view.globals.has(id);
    };
    const isGlobal = (id: string): boolean => globalsById.has(id);
    /** A value the module itself created: a literal, a fresh allocation, or a
     * binding that provably only ever holds such a value. Mutating one is
     * private to the module. A name alone proves nothing: `const buf =
     * imported.shared` holds another module's storage. */
    const isPrivateValue = (value: IrExpr, isPrivate: (id: string) => boolean): boolean => {
      switch (value.kind) {
        case "numLit":
        case "strLit":
        case "boolLit":
        case "unitLit":
          return true;
        case "arrayLit":
          return value.elems.every((elem) => isPrivateValue(elem, isPrivate));
        case "arrayNewLen":
          return isPrivateValue(value.length, isPrivate);
        case "bytesNew":
          return true; // a fresh buffer, whoever sized it
        case "varRef":
          return isPrivate(value.localId);
        case "bin":
          return isPrivateValue(value.left, isPrivate) && isPrivateValue(value.right, isPrivate);
        case "unary":
          return isPrivateValue(value.operand, isPrivate);
        case "ternary":
          return (
            isPrivateValue(value.cond, isPrivate) &&
            isPrivateValue(value.then, isPrivate) &&
            isPrivateValue(value.else_, isPrivate)
          );
        default:
          return false;
      }
    };
    /** The module's globals whose every write in this module stores a private
     * value: a literal, a fresh allocation, or another such global. The module
     * is externally unused (moduleUsed), so no other module reads them, and a
     * kept statement that reads one blocks the strip below. Everything else,
     * including a re-exported import binding, is foreign storage. */
    const ownedGlobals = (): ReadonlySet<string> => {
      const memo = ownedGlobalsMemo.get(view.file);
      if (memo !== undefined) return memo;
      const assigned = new Map<string, IrExpr[]>();
      // Every write to one of these globals counts, wherever it is written:
      // a plain assignment, an assignment in expression position, a read
      // that can put a foreign value there, or an increment.
      const tainted = new Set<string>();
      for (const fn of functions) {
        everyStmtList(fn.body, {
          expr: (node) => {
            if (node.kind === "assignExpr" && view.globals.has(node.localId)) {
              const list = assigned.get(node.localId);
              if (list === undefined) assigned.set(node.localId, [node.value]);
              else list.push(node.value);
            } else if (node.kind === "incDec" && view.globals.has(node.localId)) {
              tainted.add(node.localId);
            }
            return true;
          },
          stmt: (stmt) => {
            if (stmt.kind === "assign" && view.globals.has(stmt.localId)) {
              const list = assigned.get(stmt.localId);
              if (list === undefined) assigned.set(stmt.localId, [stmt.value]);
              else list.push(stmt.value);
            }
            return true;
          },
        });
      }
      const owned = new Set<string>();
      for (;;) {
        let changed = false;
        for (const [id, values] of assigned) {
          if (owned.has(id) || tainted.has(id)) continue;
          if (values.every((value) => isPrivateValue(value, (name) => owned.has(name)))) {
            owned.add(id);
            changed = true;
          }
        }
        if (!changed) break;
      }
      ownedGlobalsMemo.set(view.file, owned);
      return owned;
    };
    const moduleOwned = (id: string): boolean => ownedGlobals().has(id);
    /** The locals of `fn` that only ever hold private values: every write is
     * an initializer or assignment of a literal, a fresh allocation, or a
     * module-owned value. Parameters are never private (a caller's value may
     * be foreign). */
    const ownedLocals = (fn: IrFunction): Set<string> => {
      const assigned = new Map<string, IrExpr[]>();
      const note = (id: string, value: IrExpr): void => {
        // A module global's ownership is the module-level proof's alone: a
        // local proof of a global would skip what other functions store there.
        if (globalsById.has(id)) return;
        const list = assigned.get(id);
        if (list === undefined) assigned.set(id, [value]);
        else list.push(value);
      };
      const tainted = new Set<string>();
      everyStmtList(fn.body, {
        expr: (node) => {
          if (node.kind === "assignExpr") note(node.localId, node.value);
          else if (node.kind === "incDec") tainted.add(node.localId);
          return true;
        },
        stmt: (stmt) => {
          if (stmt.kind === "varDecl" && stmt.init !== null) note(stmt.localId, stmt.init);
          else if (stmt.kind === "assign") note(stmt.localId, stmt.value);
          return true;
        },
      });
      const params = new Set(fn.params.map((param) => param.localId));
      const owned = new Set<string>();
      for (let round = 0; round < 4; round++) {
        let changed = false;
        for (const [id, values] of assigned) {
          if (owned.has(id) || params.has(id) || tainted.has(id) || values.length === 0) continue;
          if (
            values.every((value) =>
              isPrivateValue(value, (name) => owned.has(name) || moduleOwned(name)),
            )
          ) {
            owned.add(id);
            changed = true;
          }
        }
        if (!changed) break;
      }
      return owned;
    };
    const ownsIn = (fn: IrFunction): ((id: string) => boolean) => {
      const owned = ownedLocals(fn);
      return (id) => moduleOwned(id) || owned.has(id);
    };
    const pure = (name: string, stack: Set<string>): boolean => {
      if (stack.has(name)) return false;
      const fn = byName.get(name);
      if (fn === undefined || fn.loc.file !== view.file) return false;
      if (fn.async || fn.generator !== undefined) return false;
      if ((fn.captures?.length ?? 0) > 0 || (fn.classCaptures?.length ?? 0) > 0) return false;
      const memo = pureMemo.get(name);
      if (memo !== undefined) return memo;
      const owns = ownsIn(fn);
      stack.add(name);
      let ok = true;
      for (const stmt of fn.body) {
        const ctx = { view, reads, writes, isGlobal, owns, pure, stack };
        const inert =
          stmt.kind === "return"
            ? stmt.value === null || inertExpr(stmt.value, ctx)
            : inertStmt(stmt, ctx);
        if (!inert) {
          ok = false;
          break;
        }
      }
      stack.delete(name);
      pureMemo.set(name, ok);
      if (ok) reached.add(name);
      return ok;
    };
    const ctx = {
      view,
      reads,
      writes,
      isGlobal,
      owns: ownsIn(view.init),
      pure,
      stack: new Set<string>(),
    };
    return { ctx, reached };
  };

  const reachedFunctions = new Set<string>();
  for (const [name, candidate] of candidates) {
    // The globals the statements this strip keeps still read: a callee that
    // writes one of them is not inert here.
    const keptReads = new Set<string>();
    const addReads = (stmts: readonly IrStmt[]): void => {
      everyStmtList([...stmts], {
        expr: (node) => {
          if (node.kind === "varRef" && globalsById.has(node.localId)) keptReads.add(node.localId);
          return true;
        },
        stmt: () => true,
      });
    };
    if (candidate.view.inner.length !== candidate.fn.body.length) addReads(candidate.view.inner);
    // A function this strip cannot drop (a registered handler, a helper the
    // module keeps) still reads module state after evaluation: a callee that
    // writes one of those globals is not inert here.
    for (const fn of functions) if (fn.name !== candidate.fn.name) addReads(fn.body);
    const { ctx, reached } = mkCheckers(candidate.view, keptReads);
    let ok = true;
    for (const stmt of candidate.view.inner) {
      if (loadOf(stmt) !== null) continue;
      if (!inertStmt(stmt, ctx)) {
        ok = false;
        break;
      }
    }
    if (!ok) {
      candidates.delete(name);
      continue;
    }
    for (const fnName of reached) reachedFunctions.add(fnName);
  }

  // Cannot throw: computeMayThrow over exactly the code the candidates run.
  {
    const reducedFunctions: IrFunction[] = [];
    for (const candidate of candidates.values())
      reducedFunctions.push({
        ...candidate.fn,
        body: candidate.view.inner.filter((stmt) => loadOf(stmt) === null),
      });
    for (const name of reachedFunctions) {
      const fn = byName.get(name);
      if (fn !== undefined) reducedFunctions.push(fn);
    }
    const may = computeMayThrow(
      { ...mod, functions: reducedFunctions },
      { stackChecks: "everyCycleMember" },
    );
    for (const name of [...candidates.keys()]) if (may.fns.has(name)) candidates.delete(name);
  }

  // Import cycles keep their evaluation order and partial exports: a cycle
  // drops as a unit or not at all. The cycle is a property of the
  // WHOLE module graph: a pure candidate can sit on a cycle that runs through
  // a retained, side-effectful initializer, and dropping the candidate would
  // splice its loads into a retained module mid-cycle, reordering observable
  // effects. Strongly connected components are therefore computed over every
  // module initializer, retained ones included.
  const cycleOf = new Map<string, number>();
  {
    const initNames = new Set<string>();
    for (const fn of functions) if (isModuleInit(fn.name)) initNames.add(fn.name);
    const edges = new Map<string, Set<string>>();
    const reverse = new Map<string, Set<string>>();
    for (const name of initNames) {
      edges.set(name, new Set());
      reverse.set(name, new Set());
    }
    for (const fn of functions) {
      if (!initNames.has(fn.name)) continue;
      const out = edges.get(fn.name)!;
      everyStmtList(fn.body, {
        expr: (node) => {
          if (node.kind === "call" && initNames.has(node.callee)) out.add(node.callee);
          return true;
        },
        stmt: () => true,
      });
    }
    for (const [from, tos] of edges) for (const to of tos) reverse.get(to)!.add(from);
    // Iterative Kosaraju: postorder of the graph, then components in reverse.
    const seen = new Set<string>();
    const order: string[] = [];
    for (const start of initNames) {
      if (seen.has(start)) continue;
      const stack: { name: string; index: number; out: readonly string[] }[] = [];
      seen.add(start);
      stack.push({ name: start, index: 0, out: [...edges.get(start)!] });
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        if (top.index < top.out.length) {
          const next = top.out[top.index++]!;
          if (!seen.has(next)) {
            seen.add(next);
            stack.push({ name: next, index: 0, out: [...edges.get(next)!] });
          }
        } else {
          order.push(top.name);
          stack.pop();
        }
      }
    }
    const component = new Map<string, number>();
    let components = 0;
    for (let i = order.length - 1; i >= 0; i--) {
      const start = order[i]!;
      if (component.has(start)) continue;
      const id = components++;
      const stack = [start];
      component.set(start, id);
      while (stack.length > 0) {
        const name = stack.pop()!;
        for (const from of reverse.get(name)!) {
          if (!component.has(from)) {
            component.set(from, id);
            stack.push(from);
          }
        }
      }
    }
    const sizes = new Map<number, number>();
    for (const name of initNames) {
      const id = component.get(name)!;
      sizes.set(id, (sizes.get(id) ?? 0) + 1);
    }
    const droppable = new Map<number, number>();
    for (const name of candidates.keys()) {
      const id = component.get(name)!;
      droppable.set(id, (droppable.get(id) ?? 0) + 1);
    }
    for (const [name] of [...candidates]) {
      const id = component.get(name)!;
      // A component of one is still a cycle when the module loads itself.
      const cyclic = (sizes.get(id) ?? 0) > 1 || edges.get(name)!.has(name);
      if (!cyclic) continue;
      cycleOf.set(name, id);
      // A cycle goes only when every initializer in it can go; otherwise it
      // keeps its members' order and none of them drops.
      if ((droppable.get(id) ?? 0) !== (sizes.get(id) ?? 0)) candidates.delete(name);
    }
  }

  // Which modules nothing reads. Start with every candidate and drop those
  // some surviving module still reaches, until nothing changes. References
  // from a module whose initializer is being dropped do not keep anything:
  // that module's code goes away with its initializer.
  //
  // One index names, for every function, global and class name, the files
  // that name it. Class definitions and module-level facts (contracts,
  // weak keys) count as references from their own file; facts with no file
  // are program-wide and count from everywhere.
  const referrers = new Map<string, Set<string>>();
  const refer = (name: string, file: string): void => {
    let files = referrers.get(name);
    if (!files) referrers.set(name, (files = new Set()));
    files.add(file);
  };
  for (const fn of functions) {
    const file = fn.loc.file;
    for (const capture of [...(fn.captures ?? []), ...(fn.classCaptures ?? [])])
      refer(capture.localId, file);
    if (fn.jsEntry !== undefined) refer(fn.jsEntry, file);
    everyStmtList(fn.body, {
      expr: (node) => {
        switch (node.kind) {
          case "call":
            refer(node.callee, file);
            break;
          case "closure":
            refer(node.fnName, file);
            break;
          case "new":
          case "classRef":
          case "instanceOf":
          case "fieldGet":
          case "fieldIncDec":
          case "caughtCheck":
          case "virtualCall":
            refer(node.className, file);
            if (node.kind === "virtualCall")
              for (const target of node.targets ?? []) refer(target, file);
            break;
          case "caughtTest":
            if (node.className !== undefined) refer(node.className, file);
            break;
          default:
            break;
        }
        if ("localId" in node && typeof node.localId === "string") refer(node.localId, file);
        return true;
      },
      stmt: (node) => {
        if (node.kind === "fieldSet") refer(node.className, file);
        if ("localId" in node && typeof node.localId === "string") refer(node.localId, file);
        return true;
      },
    });
  }
  // Module-level facts, and each class definition (its helpers and field
  // keys; a class's own name is not a reference to itself).
  const programFact = "";
  const walk = (value: unknown, file: string, skip: ReadonlySet<string>, depth: number): void => {
    if (typeof value === "string") {
      refer(value, file);
      return;
    }
    if (depth > 24) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, file, skip, depth + 1);
      return;
    }
    if (value !== null && typeof value === "object")
      for (const [key, item] of Object.entries(value))
        if (!skip.has(key)) walk(item, file, skip, depth + 1);
  };
  for (const [key, value] of Object.entries(mod))
    if (key !== "functions" && key !== "globals" && key !== "classes")
      walk(value, programFact, EMPTY_KEYS, 0);
  const CLASS_NAME_KEYS: ReadonlySet<string> = new Set([
    "name",
    "jsName",
    "methods",
    "abstractMethods",
    "prototypeNames",
    "loc",
  ]);
  for (const cls of mod.classes ?? []) {
    walk(cls, cls.loc.file, CLASS_NAME_KEYS, 0);
    // The class's methods are its own definitions but also the functions
    // its vtable names: record the referrer so a module is never dropped
    // out from under a class that reaches them.
    for (const method of cls.methods ?? []) refer(method, cls.loc.file);
    for (const method of cls.abstractMethods ?? []) refer(method, cls.loc.file);
  }
  const dropped = new Set(candidates.keys());
  const moduleUsed = (view: ModuleView, droppedFiles: ReadonlySet<string>): boolean => {
    for (const names of [view.functions, view.globals, view.classes])
      for (const name of names)
        for (const file of referrers.get(name) ?? [])
          if (file !== view.file && !droppedFiles.has(file)) return true;
    return false;
  };
  // A cycle drops as a unit: when anything still reads one member, the
  // others stay so the cycle keeps its evaluation order. Restoring happens
  // inside the fixed point, so a restored member's own dependencies are
  // re-propagated: the modules it reads stay with it.
  const byCycle = new Map<number, string[]>();
  for (const name of cycleOf.keys()) {
    const id = cycleOf.get(name)!;
    const list = byCycle.get(id);
    if (list === undefined) byCycle.set(id, [name]);
    else list.push(name);
  }
  for (let changed = true; changed;) {
    changed = false;
    const droppedFiles = new Set<string>();
    for (const name of dropped) {
      const fn = byName.get(name);
      if (fn !== undefined) droppedFiles.add(fn.loc.file);
    }
    for (const name of [...dropped]) {
      if (!moduleUsed(candidates.get(name)!.view, droppedFiles)) continue;
      dropped.delete(name);
      changed = true;
    }
    for (const list of byCycle.values())
      if (list.some((name) => !dropped.has(name)))
        for (const name of list) if (dropped.delete(name)) changed = true;
  }
  if (process.env["SCRIPTC_UNUSED_INITS_TRACE"] !== undefined)
    for (const name of dropped)
      process.stderr.write(`[unused-inits] drop ${byName.get(name)?.loc.file}: ${name}\n`);

  // A module that must run for one top-level effect can still lose the
  // computations nothing observes: keep the guard, the loads and every
  // statement that may have an effect, drop the provably inert ones no kept
  // statement reads, then drop the module code only they reached. Fail
  // closed on anything not proven (classes, throwing code, values read by
  // the kept statements).
  const strippedInits = new Map<string, IrStmt[]>();
  const strippedGlobals = new Set<string>();
  const strippedFunctions = new Set<string>();
  // Every initializer this phase could prove something about: its module is
  // externally unused, so its remaining work decides whether it can go
  // whole. Its kept statements are the body after any strip.
  const analyzed = new Map<string, { fn: IrFunction; view: ModuleView; kept: IrStmt[] }>();
  {
    const droppedFilesForUsage = new Set<string>();
    for (const name of dropped) {
      const init = byName.get(name);
      if (init !== undefined) droppedFilesForUsage.add(init.loc.file);
    }
    // Every string the whole module holds, functions and globals included:
    // a file module's namespace id is `file:<path>` and appears only there.
    const moduleStrings = new Set<string>();
    {
      const walk = (value: unknown, depth: number): void => {
        if (typeof value === "string") {
          moduleStrings.add(value);
          return;
        }
        if (depth > 32) return;
        if (Array.isArray(value)) {
          for (const item of value) walk(item, depth + 1);
          return;
        }
        if (value !== null && typeof value === "object")
          for (const item of Object.values(value)) walk(item, depth + 1);
      };
      walk(mod, 0);
    }
    for (const fn of functions) {
      if (!isModuleInit(fn.name) || fn.loc.file === entryFile || dropped.has(fn.name)) continue;
      const file = fn.loc.file;
      if ((mod.classes ?? []).some((cls) => cls.loc?.file === file)) continue;
      // A namespace object or `export *` exposes every export to reflection:
      // nothing in such a module can be assumed unread.
      if (moduleStrings.has(`file:${file}`)) continue;
      const shape = initializerShape(fn, globalsById);
      if (shape === null || shape.record !== null) continue;
      const tag = fn.name.slice("%init.".length);
      const prefix = `%g.m${tag}.`;
      const moduleFunctions = functions.filter((item) => item.loc.file === file && item !== fn);
      const moduleGlobals = globals.filter(
        (g) => g.source?.loc.file === file || g.id.startsWith(prefix),
      );
      const view: ModuleView = {
        file,
        init: fn,
        inner: [...shape.inner],
        guard: shape.guard,
        functions: new Set(moduleFunctions.map((item) => item.name)),
        globals: new Set(moduleGlobals.map((item) => item.id)),
        classes: new Set<string>(),
        globalPrefix: prefix,
      };
      if (moduleUsed(view, droppedFilesForUsage)) continue;
      const { ctx } = mkCheckers(view);
      const removable: IrStmt[] = [];
      const kept: IrStmt[] = [];
      for (const stmt of shape.inner) {
        if (loadOf(stmt) !== null) kept.push(stmt);
        else if (inertStmt(stmt, ctx)) removable.push(stmt);
        else kept.push(stmt);
      }
      if (removable.length === 0) {
        analyzed.set(fn.name, { fn, view, kept: [...shape.inner] });
        continue;
      }
      // The removed statements must be unable to throw (a throw is
      // observable even when the values are not).
      const reduced: IrFunction = { ...fn, body: removable };
      const may = computeMayThrow(
        { ...mod, functions: [reduced, ...moduleFunctions] },
        { stackChecks: "everyCycleMember" },
      );
      if (may.fns.has(fn.name)) {
        analyzed.set(fn.name, { fn, view, kept: [...shape.inner] });
        continue;
      }
      // No kept statement may read a binding the removed statements write.
      const written = new Set<string>();
      for (const stmt of removable)
        everyStmtList([stmt], {
          expr: (node) => {
            if ("localId" in node && typeof node.localId === "string") written.add(node.localId);
            return true;
          },
          stmt: (node) => {
            if ("localId" in node && typeof node.localId === "string") written.add(node.localId);
            return true;
          },
        });
      let readKept = false;
      for (const stmt of kept)
        everyStmtList([stmt], {
          expr: (node) => {
            if (
              !readKept &&
              "localId" in node &&
              typeof node.localId === "string" &&
              written.has(node.localId)
            )
              readKept = true;
            return true;
          },
          stmt: () => true,
        });
      if (readKept) {
        analyzed.set(fn.name, { fn, view, kept: [...shape.inner] });
        continue;
      }
      // What survives must not read what the strip removes. The kept
      // statements are only the roots: their calls, closures and callback
      // arguments reach module functions, whose bodies reach more functions
      // and globals. A global read anywhere in that closure of code is
      // retained, and a removable statement that writes one moves to the
      // kept set. Unknown or dynamic reach (a call through a value, a
      // dynamic invocation) fails closed: every module function is retained.
      const local = new Map(moduleFunctions.map((item) => [item.name, item]));
      const globalIds = view.globals;
      const readBy = new Set<string>();
      const reachable = new Set<string>();
      // Statements stay in their original order: a moved statement returns to
      // its place among the kept ones, never after them.
      const removed = new Set(removable);
      for (;;) {
        readBy.clear();
        reachable.clear();
        let dynamic = false;
        const keptNow = shape.inner.filter((stmt) => !removed.has(stmt));
        const scan = (body: readonly IrStmt[]): void => {
          everyStmtList([...body], {
            expr: (node) => {
              if (node.kind === "call") {
                if (local.has(node.callee)) reachable.add(node.callee);
              } else if (node.kind === "closure") {
                if (local.has(node.fnName)) reachable.add(node.fnName);
              } else if (node.kind === "callValue" || node.kind === "dynCall") {
                dynamic = true;
              }
              if (
                "localId" in node &&
                typeof node.localId === "string" &&
                globalIds.has(node.localId)
              )
                readBy.add(node.localId);
              return true;
            },
            stmt: (node) => {
              if (
                "localId" in node &&
                typeof node.localId === "string" &&
                globalIds.has(node.localId)
              )
                readBy.add(node.localId);
              return true;
            },
          });
        };
        const scanned = new Set<string>();
        const scanFn = (name: string): void => {
          if (scanned.has(name)) return;
          const target = local.get(name);
          if (target === undefined) return;
          scanned.add(name);
          // A boxed closure's jsval entry is named only by the field.
          if (target.jsEntry !== undefined) reachable.add(target.jsEntry);
          scan(target.body);
        };
        scan(keptNow);
        // Follow every function the kept statements reach, through their
        // calls, closures and callback arguments, until no new one appears.
        while (true) {
          const next = [...reachable].find((name) => !scanned.has(name));
          if (next === undefined) break;
          scanFn(next);
        }
        if (dynamic) {
          for (const item of moduleFunctions) {
            scan(item.body);
            reachable.add(item.name);
          }
        }
        const moved = [...removed].filter((stmt) => {
          let touches = false;
          everyStmtList([stmt], {
            expr: (node) => {
              if ("localId" in node && typeof node.localId === "string" && readBy.has(node.localId))
                touches = true;
              return true;
            },
            stmt: (node) => {
              if ("localId" in node && typeof node.localId === "string" && readBy.has(node.localId))
                touches = true;
              return true;
            },
          });
          return touches;
        });
        if (moved.length === 0) break;
        for (const stmt of moved) removed.delete(stmt);
      }
      const stripKept = shape.inner.filter((stmt) => !removed.has(stmt));
      const stripRemovable = shape.inner.filter((stmt) => removed.has(stmt));
      analyzed.set(fn.name, { fn, view, kept: stripKept });
      if (process.env["SCRIPTC_UNUSED_INITS_TRACE"] !== undefined)
        process.stderr.write(
          `[strip] ${file} removed=${stripRemovable.length} kept=${stripKept.length}\n`,
        );
      strippedInits.set(fn.name, stripKept);
      for (const stmt of stripRemovable)
        everyStmtList([stmt], {
          expr: (node) => {
            if ("localId" in node && globalIds.has(node.localId)) strippedGlobals.add(node.localId);
            return true;
          },
          stmt: (node) => {
            if ("localId" in node && globalIds.has(node.localId)) strippedGlobals.add(node.localId);
            return true;
          },
        });
      for (const item of moduleFunctions)
        if (!reachable.has(item.name)) strippedFunctions.add(item.name);
    }
  }

  // An initializer whose whole remaining body is residue is dropped: only
  // its guard, empty blocks, and calls to initializers that have already
  // run by the time it would (the module evaluation pre-order from the
  // entry). Its loaded flag and unread module globals go with it, and the
  // calls to it from other initializers become no-ops. Everything is a
  // proof over the static initializer graph: an initializer the graph does
  // not reach, or one a function mentions, stays.
  const droppedEmptyInits = new Set<string>();
  {
    const entryInit = functions.find(
      (item) => isModuleInit(item.name) && item.loc.file === entryFile,
    );
    const preOf = new Map<string, number>();
    if (entryInit !== undefined) {
      let next = 0;
      const visit = (name: string): void => {
        if (preOf.has(name)) return;
        preOf.set(name, next++);
        const fn = byName.get(name);
        if (fn === undefined) return;
        for (const stmt of fn.body) {
          const callee = loadOf(stmt);
          if (callee !== null) visit(callee);
        }
      };
      visit(entryInit.name);
    }
    // A function that is not one of the analyzed initializers keeps every
    // initializer it names: dropping one would leave a dangling call.
    // Only a top-level load in the entry initializer or in an analyzed one
    // can be dropped with the initializer it names. Any other mention (a
    // nested call, a function, a value) keeps that initializer.
    const protectedInits = new Set<string>();
    for (const fn of functions) {
      if (fn === entryInit) {
        for (const stmt of fn.body) {
          if (loadOf(stmt) !== null) continue;
          everyStmtList([stmt], {
            expr: (node) => {
              if (node.kind === "call" && isModuleInit(node.callee))
                protectedInits.add(node.callee);
              return true;
            },
            stmt: () => true,
          });
        }
        continue;
      }
      const analyzedInit = analyzed.get(fn.name);
      for (const stmt of fn.body) {
        if (analyzedInit !== undefined && loadOf(stmt) !== null) continue;
        everyStmtList([stmt], {
          expr: (node) => {
            if (node.kind === "call" && isModuleInit(node.callee)) protectedInits.add(node.callee);
            const id = "localId" in node ? node.localId : undefined;
            if (typeof id === "string" && isModuleInit(id)) protectedInits.add(id);
            return true;
          },
          stmt: () => true,
        });
      }
    }
    const pureValue = (expr: IrExpr): boolean =>
      expr.kind === "numLit" ||
      expr.kind === "strLit" ||
      expr.kind === "boolLit" ||
      expr.kind === "unitLit" ||
      expr.kind === "varRef";
    const residue = (initName: string, stmt: IrStmt): boolean => {
      const callee = loadOf(stmt);
      if (callee !== null) {
        if (droppedEmptyInits.has(callee)) return true;
        // %init.0 has no run-once guard: a second call runs its body again.
        if (callee === entryInit?.name) return false;
        const before = preOf.get(callee);
        const self = preOf.get(initName);
        return before !== undefined && self !== undefined && before < self;
      }
      if (stmt.kind === "block" && stmt.body.length === 0) return true;
      if (
        stmt.kind === "if" &&
        stmt.then.length === 0 &&
        (stmt.else_ === null || stmt.else_.length === 0) &&
        pureValue(stmt.cond)
      )
        return true;
      return false;
    };
    for (let changed = true; changed;) {
      changed = false;
      for (const [name, item] of analyzed) {
        if (droppedEmptyInits.has(name) || protectedInits.has(name)) continue;
        if (item.kept.every((stmt) => residue(name, stmt))) {
          droppedEmptyInits.add(name);
          changed = true;
        }
      }
    }
    for (const [name, item] of analyzed) {
      if (droppedEmptyInits.has(name)) {
        strippedInits.delete(name);
        strippedGlobals.add(item.view.guard);
        for (const id of item.view.globals) strippedGlobals.add(id);
        continue;
      }
      const kept = item.kept.filter((stmt) => {
        const callee = loadOf(stmt);
        return callee === null || !droppedEmptyInits.has(callee);
      });
      if (kept.length !== item.kept.length) strippedInits.set(name, kept);
    }
    if (process.env["SCRIPTC_UNUSED_INITS_TRACE"] !== undefined)
      for (const name of droppedEmptyInits)
        process.stderr.write(`[unused-inits] drop empty ${byName.get(name)?.loc.file}: ${name}\n`);
  }

  // Splice each dropped initializer's loads into its callers, recursively.
  // A shared dependency is expanded once per splice, not once per import path:
  // a diamond of imported modules otherwise copies the whole reachable graph
  // into every path (exponential in the depth of shared imports). The
  // dropped initializers all carry a run-once guard, so a later load of an
  // already-spliced module would be a no-op; leaving it out is equivalent.
  const expandedLoads = new Map<string, IrStmt[]>();
  const expandLoads = (name: string, out: IrStmt[], emitted: Set<string>): void => {
    for (const stmt of candidates.get(name)!.view.inner) {
      const callee = loadOf(stmt);
      if (callee === null) continue;
      // The entry initializer has no run-once guard, so a repeated load of it
      // is not the no-op every other module's load is.
      if (callee !== "%init.0") {
        if (emitted.has(callee)) continue;
        emitted.add(callee);
      }
      if (!dropped.has(callee)) {
        out.push(stmt);
        continue;
      }
      expandLoads(callee, out, emitted);
    }
  };
  const loadsFor = (name: string): IrStmt[] => {
    const memo = expandedLoads.get(name);
    if (memo !== undefined) return memo;
    const out: IrStmt[] = [];
    expandLoads(name, out, new Set([name]));
    expandedLoads.set(name, out);
    return out;
  };
  const rewrite = (body: IrStmt[]): IrStmt[] => {
    let changed = false;
    const out: IrStmt[] = [];
    for (const stmt of body) {
      const callee = loadOf(stmt);
      if (callee !== null && dropped.has(callee)) {
        for (const load of loadsFor(callee)) out.push(load);
        changed = true;
      } else out.push(stmt);
    }
    return changed ? out : body;
  };
  const droppedFiles = new Set<string>();
  for (const name of dropped) {
    const fn = byName.get(name);
    if (fn !== undefined) droppedFiles.add(fn.loc.file);
  }
  const keptFunctions: IrFunction[] = [];
  let rewritten = false;
  for (const fn of functions) {
    if (dropped.has(fn.name)) continue;
    if (droppedEmptyInits.has(fn.name)) continue;
    if (strippedFunctions.has(fn.name)) continue;
    if (droppedFiles.has(fn.loc.file)) continue; // the module's other code dies with its init
    const withoutEmpty = (body: IrStmt[]): IrStmt[] => {
      if (droppedEmptyInits.size === 0) return body;
      const out = body.filter((stmt) => {
        const callee = loadOf(stmt);
        return callee === null || !droppedEmptyInits.has(callee);
      });
      return out.length === body.length ? body : out;
    };
    const stripped = strippedInits.get(fn.name);
    if (stripped !== undefined) {
      const body = withoutEmpty(rewrite([...fn.body.slice(0, 2), ...stripped]));
      keptFunctions.push({ ...fn, body });
      rewritten = true;
      continue;
    }
    const body = withoutEmpty(rewrite(fn.body));
    if (body !== fn.body) rewritten = true;
    keptFunctions.push(body === fn.body ? fn : { ...fn, body });
  }

  // Globals: a module global of a dropped module, or a dropped
  // initializer's guard, goes when nothing kept names it.
  const referenced = referencedStrings(mod, keptFunctions);
  const droppedPrefixes: string[] = [];
  for (const name of dropped) {
    const prefix = candidates.get(name)!.view.globalPrefix;
    if (prefix !== null) droppedPrefixes.push(prefix);
  }
  const keptGlobals = globals.filter((g) => {
    if (strippedGlobals.has(g.id) && !referenced.has(g.id)) return false;
    const ownDropped =
      droppedFiles.has(g.source?.loc.file ?? "") ||
      droppedPrefixes.some((prefix) => g.id.startsWith(prefix));
    const isGuard = [...dropped].some((name) => candidates.get(name)!.view.guard === g.id);
    if (!ownDropped && !isGuard) return true;
    if (referenced.has(g.id)) return true;
    // A global another removed global's type would need cannot happen; a
    // metadata string that equals the id kept it above.
    return false;
  });
  if (
    !rewritten &&
    keptFunctions.length === functions.length &&
    keptGlobals.length === globals.length
  )
    return mod;
  return { ...mod, functions: keptFunctions, globals: keptGlobals };
}

function cjsBookkeeping(name: string): boolean {
  return (
    name === "%exportsThis" ||
    name === "%exportsObj" ||
    name === "%evaluating" ||
    name === "%failed"
  );
}

interface InertContext {
  view: ModuleView;
  reads: (id: string) => boolean;
  writes: (id: string) => boolean;
  isGlobal: (id: string) => boolean;
  /** Whether `id` names storage this module owns: one of its own globals. */
  owns: (id: string) => boolean;
  pure: (name: string, stack: Set<string>) => boolean;
  stack: Set<string>;
}

/** Array methods that can reach other code or convert an element: they are
 * not private even on an array the module itself built. The rest only move
 * or compare the module's own values, so a top-level call on its own array
 * touches no foreign state; computeMayThrow decides whether it can throw. */
const OPEN_ARR_METHODS: ReadonlySet<string> = new Set<string>([
  "join",
  "sort",
  "toLocaleString",
  "toString",
  "map",
  "flatMap",
  "filter",
  "forEach",
  "reduce",
  "reduceRight",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
]);

/** Storage kinds that are private when their receiver is module-owned; the
 * throwing question is computeMayThrow's. */
const PRIVATE_KINDS: ReadonlySet<IrExpr["kind"]> = new Set<IrExpr["kind"]>([
  "arrIntrinsic",
  "bytesIntrinsic",
  "bytesNew",
]);

/** A value the module itself allocated. */
function ownedValue(node: IrExpr, ctx: InertContext): boolean {
  return (
    (node.kind === "varRef" && ctx.owns(node.localId)) ||
    node.kind === "arrayLit" ||
    node.kind === "arrayNewLen" ||
    node.kind === "bytesNew"
  );
}

function inertExpr(node: IrExpr, ctx: InertContext): boolean {
  if (
    (!CLOSED_EXPRS.has(node.kind) && !PRIVATE_KINDS.has(node.kind)) ||
    (MUTATING_EXPRS.has(node.kind) && node.kind !== "arrIntrinsic")
  )
    return false;
  switch (node.kind) {
    case "varRef":
      if (!ctx.reads(node.localId)) return false;
      break;
    case "assignExpr":
    case "incDec":
      if (!ctx.writes(node.localId)) return false;
      break;
    case "libCall":
      if (!CLOSED_LIB_FNS.has(node.fn)) return false;
      break;
    case "strIntrinsic":
      if (OPEN_STR_METHODS.has(node.method)) return false;
      break;
    case "arrIntrinsic":
      // An array the module itself built is private storage: reading its
      // length or moving its own values is unobservable when the module is
      // unused. Element conversions and callbacks are not; the throwing
      // question is computeMayThrow's.
      if (!ownedValue(node.receiver, ctx) || OPEN_ARR_METHODS.has(node.method)) return false;
      break;
    case "bytesIntrinsic":
      // The same for a byte buffer the module itself allocated.
      if (!ownedValue(node.receiver, ctx)) return false;
      break;
    case "bytesNew":
      // A fresh byte buffer is private to the module; a bad length is a
      // throw, which computeMayThrow already models.
      break;
    case "closure": {
      // A function value's creation is inert only when its body is too: a
      // closure can carry the module's last reachable reference to classes,
      // helpers or state, and looking into it keeps the drop conservative.
      if (!ctx.view.functions.has(node.fnName)) return false;
      for (const capture of node.captures) if (ctx.isGlobal(capture)) return false;
      if (!ctx.pure(node.fnName, ctx.stack)) return false;
      return true;
    }
    case "call":
      if (isModuleInit(node.callee)) return false;
      if (!ctx.pure(node.callee, ctx.stack)) return false;
      break;
    case "callValue":
    case "newValue":
    case "new":
    case "intrinsic":
    case "ffiCall":
      return false;
    default:
      break;
  }
  return everyExprChild(
    node,
    (child) => inertExpr(child, ctx),
    (child) => inertStmt(child, ctx),
  );
}

/** A number a loop bound can be compared against without an unbounded or
 * non-terminating trip: a finite literal, arithmetic of finite literals, or a
 * string's length (every string is finite and immutable). */
function finiteBound(node: IrExpr): boolean {
  switch (node.kind) {
    case "numLit":
      return Number.isFinite(node.value);
    case "bin": {
      const left = node.left,
        right = node.right;
      if (left.kind !== "numLit" || right.kind !== "numLit") return false;
      let value: number;
      switch (node.op) {
        case "+":
          value = left.value + right.value;
          break;
        case "-":
          value = left.value - right.value;
          break;
        case "*":
          value = left.value * right.value;
          break;
        default:
          return false;
      }
      return Number.isFinite(value);
    }
    case "strIntrinsic":
      return node.method === "length";
    default:
      return false;
  }
}

/** A counted loop that provably stops: a fresh induction variable, a positive
 * constant step, and a comparison against a finite bound that is a literal or
 * a string's length. Anything else (a `for(;;)`, a bound from an array that
 * the body may grow, a step from state the body may change, a body that
 * writes the induction variable) stays out: a loop that might not terminate
 * is observable (Node would hang). */
function finiteLoop(node: Extract<IrStmt, { kind: "for" }>): boolean {
  const init = node.init,
    cond = node.cond,
    update = node.update;
  if (init === null || cond === null || update === null) return false;
  if (init.kind !== "varDecl" && init.kind !== "assign") return false;
  const variable = init.localId;
  const start = init.kind === "varDecl" ? init.init : init.value;
  if (start === null || start.kind !== "numLit" || !Number.isFinite(start.value)) return false;
  // cond: `<`/`<=` of the induction variable and a finite bound (either side).
  if (cond.kind !== "bin") return false;
  if (cond.op !== "<" && cond.op !== "<=") return false;
  const isVariable = (e: IrExpr): boolean => e.kind === "varRef" && e.localId === variable;
  if (
    !(
      (isVariable(cond.left) && finiteBound(cond.right)) ||
      (isVariable(cond.right) && finiteBound(cond.left))
    )
  )
    return false;
  // update: `variable += k` or `variable++`, k a positive constant.
  const positiveStep = (value: IrExpr): number | null => {
    if (
      value.kind === "bin" &&
      value.op === "+" &&
      isVariable(value.left) &&
      value.right.kind === "numLit"
    )
      return value.right.value;
    return null;
  };
  if (update.kind === "assign") {
    if (update.localId !== variable) return false;
    const step = positiveStep(update.value);
    if (step === null || !(step > 0) || !Number.isFinite(step)) return false;
  } else if (update.kind === "exprStmt") {
    const expr = update.expr;
    if (expr.kind === "incDec" && expr.localId === variable && expr.op === "+") {
      // x++ is the unit step.
    } else {
      const step = positiveStep(expr);
      if (step === null || !(step > 0) || !Number.isFinite(step)) return false;
    }
  } else return false;
  // The body must not rewrite the induction variable.
  let writes = false;
  everyStmtList(node.body, {
    expr: (expr) => {
      if ("localId" in expr && expr.localId === variable) writes = true;
      return true;
    },
    stmt: (stmt) => {
      if ("localId" in stmt && stmt.localId === variable) writes = true;
      return true;
    },
  });
  return !writes;
}

function inertStmt(node: IrStmt, ctx: InertContext): boolean {
  if (!INERT_STMTS.has(node.kind)) return false;
  switch (node.kind) {
    case "bytesSet":
      // A write into a buffer the module itself allocated is private.
      if (!ownedValue(node.arr, ctx)) return false;
      break;
    case "for":
      // A loop that provably stops moves only the module's own values like
      // any other statement; the rest stay out (they may not terminate).
      if (!finiteLoop(node)) return false;
      break;
    case "varDecl":
      if (!ctx.writes(node.localId)) return false;
      break;
    case "assign":
      if (!ctx.writes(node.localId)) return false;
      break;
    case "return":
      if (node.value !== null) return false;
      break;
    default:
      break;
  }
  return everyStmtChild(
    node,
    (child) => inertExpr(child, ctx),
    (child) => inertStmt(child, ctx),
  );
}

/** Every string the module holds outside its functions and globals: a
 * conservative answer to "could anything else name this global?". */
function referencedStrings(mod: IrModule, functions: readonly IrFunction[]): Set<string> {
  const out = new Set<string>();
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === "string") {
      out.add(value);
      return;
    }
    if (depth > 24) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const item of Object.values(value)) walk(item, depth + 1);
    }
  };
  for (const [key, value] of Object.entries(mod))
    if (key !== "functions" && key !== "globals") walk(value, 0);
  for (const fn of functions) {
    walk(fn.body, 0);
    walk(fn.captures ?? [], 0);
    walk(fn.classCaptures ?? [], 0);
    walk(fn.jsEntry ?? null, 0);
  }
  return out;
}
