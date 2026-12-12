import type { IrExpr, IrFunction, IrModule, IrStmt } from "../../ir/ir.js";
import { INT32_FALLBACK_SUFFIX } from "../../ir/parameter-versions.js";
import { everyStmtList } from "../../ir/traverse.js";
import type { IrNodeIndex } from "../../ir/node-index.js";
import { isLazyGroupRun } from "../lazy-initializers.js";

/** The per-function node budget emitFunction has always used for a lifted
 * closure body. */
export const ALWAYS_INLINE_NODE_BUDGET = 120;

/** How many nodes of forced closure copies any one caller may hold. A small
 * closure's budget is per body, so a large function can still gather dozens
 * of them (setThumb calls `min()` 15 times, `max()` 9): every `alwaysinline`
 * site copies the body into the caller, and the address-taken original has
 * to stay, so the caller grows by the sum. A caller past this budget keeps
 * no forced copies; its calls stay the direct calls they were before
 * closures were inlined, and small functions keep the hint. */
export const ALWAYS_INLINE_PER_CALLER_BUDGET = ALWAYS_INLINE_NODE_BUDGET;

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
  // What every caller would copy into itself: each direct call site copies
  // its callee's transitive expansion. A caller at or under the budget keeps
  // all its forced copies; one past it keeps none, because the hint is per
  // definition and the copies it forces cannot be limited per call site.
  const demoted = new Set<string>();
  for (const fn of mod.functions) {
    const callees = calls.get(fn.name);
    if (callees === undefined) continue;
    let copied = 0;
    for (const [callee, count] of callees) {
      if (!marked.has(callee)) continue;
      const inner = sizeOf(callee);
      if (Number.isFinite(inner)) copied += inner * count;
    }
    if (copied <= ALWAYS_INLINE_PER_CALLER_BUDGET) continue;
    for (const callee of callees.keys()) if (marked.has(callee)) demoted.add(callee);
  }
  for (const name of demoted) marked.delete(name);
  return marked;
}

/* A bounded transitive cost for always-inlined call chains.
 *
 * An `alwaysinline` call copies its callee's body into the caller, and
 * every `alwaysinline` call inside that body is copied with it. A compact
 * chain of small functions can therefore expand at each call site to the
 * size of the whole chain, and a chain that calls its predecessor more than
 * once multiplies at every layer. The inlining heuristics
 * (loop-callees.ts, loop-entry-versions.ts) ask this module whether the
 * expansion a candidate drags in stays within a budget before they mark a
 * call; a chain that passes the budget, or that revisits a body on its own
 * copy path, is left to LLVM's cost model. */

/** What one function contributes to an inlined copy. */
export interface InlineCost {
  /** The body's size in the units the caller counts (IR nodes or
   * statements), including nested ones. */
  readonly nodes: number;
  /** Direct call sites in the body, by callee name. */
  readonly calls: ReadonlyMap<string, number>;
}

/** The size a copy of `name` expands to: its own body plus, for every
 * direct call it makes, the callee's expanded size counted once per call
 * site. Calls to functions absent from `costs` (runtime entry points and
 * other bodies the caller leaves to LLVM) copy nothing.
 *
 * Returns null when the expansion passes `budget`, or when the copy path
 * revisits a body (recursion and mutual recursion never fit).
 *
 * The walk keeps its own stack, so a long chain is declined by the budget
 * rather than by the JS call stack. Each body is entered with only the
 * budget its callers have left once their own size and their earlier
 * copies are counted, so a chain that cannot fit stops at the first body
 * past that budget instead of being walked to its end. */
export function expandedNodes(
  name: string,
  costs: ReadonlyMap<string, InlineCost>,
  budget: number,
): number | null {
  /** A body being expanded: its own size, the calls left to visit, and the
   * running total of its size plus every copy it reached. */
  interface Frame {
    readonly name: string;
    /** The budget this body and everything it calls may still use. */
    readonly remaining: number;
    readonly calls: readonly (readonly [string, number])[];
    /** Call sites of this body in the copy that opened it. */
    readonly sites: number;
    next: number;
    total: number;
  }
  /** A body's finished size (`null` when no copy fits) with its call
   * sites, or a body opened for expansion. */
  type Step = { readonly done: number | null; readonly sites: number } | { readonly frame: Frame };

  const memo = new Map<string, number | null>();
  const onPath = new Set<string>();
  const stack: Frame[] = [];
  const key = (current: string, remaining: number): string => `${remaining}\u0000${current}`;

  // Answers a body's contribution directly when it needs no frame: a body
  // already being copied is recursion, a body whose own size passes what is
  // left cannot fit, and a body with no entry here copies nothing. A memo
  // hit repeats a size measured under the same remaining budget; its `null`
  // says no copy of that body fits in it.
  const open = (current: string, remaining: number, sites: number): Step => {
    if (remaining < 0 || onPath.has(current)) return { done: null, sites };
    const cached = memo.get(key(current, remaining));
    if (cached !== undefined) return { done: cached, sites };
    const cost = costs.get(current);
    if (cost === undefined) return { done: 0, sites };
    if (cost.nodes > remaining) return { done: null, sites };
    onPath.add(current);
    return {
      frame: {
        name: current,
        remaining,
        calls: [...cost.calls],
        sites,
        next: 0,
        total: cost.nodes,
      },
    };
  };

  const close = (frame: Frame, done: number | null): Step => {
    stack.pop();
    onPath.delete(frame.name);
    memo.set(key(frame.name, frame.remaining), done);
    return { done, sites: frame.sites };
  };

  let step = open(name, budget, 1);
  for (;;) {
    if ("frame" in step) stack.push(step.frame);
    else {
      // The size just measured belongs to the body on top of the stack.
      if (stack.length === 0) return step.done;
      const frame = stack[stack.length - 1]!;
      if (step.done !== null) frame.total += step.done * step.sites;
      // A copy that does not fit what its caller has left leaves nothing to
      // count, in that caller or in any body above it.
      if (step.done === null || frame.total > frame.remaining) {
        step = close(frame, null);
        continue;
      }
    }
    // Visit the next call of the body on top, or finish it.
    const frame = stack[stack.length - 1]!;
    if (frame.next >= frame.calls.length) {
      step = close(frame, frame.total);
      continue;
    }
    const [callee, sites] = frame.calls[frame.next++]!;
    step = open(callee, frame.remaining - frame.total, sites);
  }
}
