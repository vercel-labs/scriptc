import type { IrExpr, IrFunction, IrModule, IrStmt } from "../../ir/ir.js";
import { INT32_FALLBACK_SUFFIX } from "../../ir/parameter-versions.js";
import { everyStmtList } from "../../ir/traverse.js";
import type { IrNodeIndex } from "../../ir/node-index.js";
import { isLazyGroupRun } from "../lazy-initializers.js";

/** The per-function node budget emitFunction has always used for a lifted
 * closure body. */
export const ALWAYS_INLINE_NODE_BUDGET = 120;

/** No transitive inlined size ever needs to exceed this: every value at or
 * above it is rejected by the budget, and the cap keeps the multiplications
 * below from overflowing. */
const SIZE_CAP = 1_000_000;

/** The deepest call chain the budget follows. A deeper chain cannot stay
 * under the node budget, and the cap keeps the walk's recursion bounded on
 * adversarial input. */
const MAX_CHAIN_DEPTH = 256;

/** The functions whose bodies are emitted `noinline` by name
 * (emitFunction's attribute rules). A closure behind one of these is never
 * inlined, so calls to it add nothing to a caller's inlined size. */
function noInlineByName(name: string, versioned: ReadonlySet<string>): boolean {
  return (
    name.startsWith("%dyn.class.protocol.fallback.") ||
    name.startsWith("%rec.inherited.") ||
    isLazyGroupRun(name) ||
    name.includes(INT32_FALLBACK_SUFFIX) ||
    versioned.has(name)
  );
}

/** The names `versionLoopBoundParameters` split into a copy and a fallback:
 * the copy is emitted `noinline` (emitFunction). */
function versionedNames(mod: IrModule): Set<string> {
  const names = new Set<string>();
  for (const fn of mod.functions) {
    const at = fn.name.indexOf(INT32_FALLBACK_SUFFIX);
    if (at > 0) names.add(fn.name.slice(0, at));
  }
  return names;
}

/** Whether a lifted closure body may receive the alwaysinline hint at all,
 * ignoring size: the same shape and name tests emitFunction applies before
 * the size budget. */
function eligible(fn: IrFunction, versioned: ReadonlySet<string>): boolean {
  return (
    fn.captures !== undefined && !fn.async && !fn.generator && !noInlineByName(fn.name, versioned)
  );
}

/** A call site that LLVM devirtualizes to a named function: a direct
 * `call`, a call of a literal closure, or a `callValue` through a binding
 * the constant-callback census resolves. */
function callTarget(
  expr: IrExpr,
  owner: string,
  callbacks: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string | undefined {
  if (expr.kind === "call") return expr.callee;
  if (expr.kind !== "callValue") return undefined;
  if (expr.callee.kind === "closure") return expr.callee.fnName;
  if (expr.callee.kind === "varRef") return callbacks.get(owner)?.get(expr.callee.localId);
  return undefined;
}

/** The alwaysinline hint a lifted closure body may carry: its own node count
 * stays small AND its TRANSITIVE inlined expansion stays within the same
 * budget.
 *
 * A closure that calls another alwaysinline closure twice is copied twice
 * into its caller; a chain of such closures turns linear source into 2^depth
 * emitted code. The per-function cap cannot see that: every layer is small.
 * This pass budgets the size LLVM will actually inline — the body's own
 * nodes plus, at every devirtualized call site, the transitive inlined size
 * of the callee — so a chain stops receiving the hint once the expansion
 * passes the budget. Recursive and mutually recursive closures are never
 * marked: a cycle leaves the size unbounded.
 *
 * Call sites are resolved with the same census the emitter uses to choose
 * its direct entry (constant-callbacks.ts): a global or local binding that
 * every write leaves holding one closure is devirtualized in the emitted IR,
 * and only such a site inherits the callee's expansion. */
export function findAlwaysInlineClosures(
  mod: IrModule,
  nodes: IrNodeIndex,
  callbacks: ReadonlyMap<string, ReadonlyMap<string, string>>,
): ReadonlySet<string> {
  const byName = new Map(mod.functions.map((fn) => [fn.name, fn]));
  const versioned = versionedNames(mod);
  // Per function, each devirtualized call site naming an alwaysinline-eligible
  // closure, and how many times it names it. Everything else cannot be
  // copied into the caller by the hint.
  const calls = new Map<string, Map<string, number>>();
  for (const fn of mod.functions) {
    const counts = new Map<string, number>();
    const expr = (e: IrExpr): boolean => {
      const target = callTarget(e, fn.name, callbacks);
      const callee = target === undefined ? undefined : byName.get(target);
      if (callee !== undefined && eligible(callee, versioned))
        counts.set(target!, (counts.get(target!) ?? 0) + 1);
      return true;
    };
    // everyStmtList walks the statements, and `expr` is called for each
    // expression child; a statement-level node only needs the statement
    // walk.
    everyStmtList(fn.body, {
      stmt: (_s: IrStmt) => true,
      expr,
    });
    calls.set(fn.name, counts);
  }
  const sizes = new Map<string, number>();
  const visiting = new Set<string>();
  // Rejected sizes are cached too: a cycle would otherwise be re-walked
  // along every path that reaches it, which a wide call graph could make
  // exponential. A chain longer than MAX_CHAIN_DEPTH is already far past
  // the node budget, so treating the node at the cap as unbounded can only
  // drop a hint, never keep one that would expand past the budget.
  const atLeastCap = (name: string, size: number): number => {
    sizes.set(name, size);
    return size;
  };
  const sizeOf = (name: string): number => {
    const known = sizes.get(name);
    if (known !== undefined) return known;
    const fn = byName.get(name);
    if (fn === undefined) return 0;
    // A call back into the chain being expanded makes it recursive: no
    // finite size describes it, so nothing on the cycle may be hinted.
    if (visiting.has(name) || visiting.size >= MAX_CHAIN_DEPTH) return atLeastCap(name, Infinity);
    const own = nodes.nodeCount(fn);
    if (own === undefined) return atLeastCap(name, Infinity);
    if (own > SIZE_CAP) return atLeastCap(name, SIZE_CAP);
    visiting.add(name);
    try {
      let total = own;
      for (const [callee, count] of calls.get(name) ?? []) {
        const inner = sizeOf(callee);
        if (!Number.isFinite(inner)) return atLeastCap(name, Infinity);
        const expansion = Math.min(SIZE_CAP, inner) * Math.min(SIZE_CAP, count);
        if (expansion >= SIZE_CAP) return atLeastCap(name, SIZE_CAP);
        total += expansion;
        if (total >= SIZE_CAP) return atLeastCap(name, SIZE_CAP);
      }
      sizes.set(name, total);
      return total;
    } finally {
      visiting.delete(name);
    }
  };
  const marked = new Set<string>();
  for (const fn of mod.functions) {
    if (!eligible(fn, versioned)) continue;
    if (sizeOf(fn.name) <= ALWAYS_INLINE_NODE_BUDGET) marked.add(fn.name);
  }
  return marked;
}
