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
