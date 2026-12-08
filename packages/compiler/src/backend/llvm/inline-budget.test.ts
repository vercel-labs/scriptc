import { expect, test } from "vitest";
import { expandedNodes, type InlineCost } from "./inline-budget.js";

const cost = (nodes: number, calls: Record<string, number> = {}): InlineCost => ({
  nodes,
  calls: new Map(Object.entries(calls)),
});
const costs = (entries: Record<string, InlineCost>): Map<string, InlineCost> =>
  new Map(Object.entries(entries));

/** A chain of `length` bodies, each `nodes` nodes and calling the body
 * below it once, ending in a leaf with no calls. */
function chain(length: number, nodes: number): Map<string, InlineCost> {
  const bodies = new Map<string, InlineCost>();
  for (let body = 1; body <= length; body++)
    bodies.set(`c${body}`, body === 1 ? cost(nodes) : cost(nodes, { [`c${body - 1}`]: 1 }));
  return bodies;
}

/** A map that counts the bodies an expansion asks about. */
class CountingCosts extends Map<string, InlineCost> {
  reads = 0;
  override get(name: string): InlineCost | undefined {
    this.reads++;
    return super.get(name);
  }
}

test("a leaf expands to its own body", () => {
  expect(expandedNodes("leaf", costs({ leaf: cost(7) }), 10)).toBe(7);
});

test("every call site counts its callee again", () => {
  const module = costs({
    leaf: cost(4),
    twice: cost(3, { leaf: 2 }),
    once: cost(3, { twice: 1 }),
  });
  expect(expandedNodes("twice", module, 100)).toBe(3 + 2 * 4);
  expect(expandedNodes("once", module, 100)).toBe(3 + 3 + 2 * 4);
});

test("a chain past the budget is refused", () => {
  const module = costs({
    leaf: cost(4),
    second: cost(3, { leaf: 3 }),
    third: cost(3, { second: 3 }),
  });
  expect(expandedNodes("third", module, 100)).toBe(3 + 3 * (3 + 3 * 4));
  // 48 fits a budget of 48 and not one of 47.
  expect(expandedNodes("third", module, 48)).toBe(48);
  expect(expandedNodes("third", module, 47)).toBeNull();
});

test("recursion and mutual recursion are refused", () => {
  const recursive = costs({ self: cost(2, { self: 1 }) });
  expect(expandedNodes("self", recursive, 100)).toBeNull();
  const mutual = costs({
    ping: cost(2, { pong: 1 }),
    pong: cost(2, { ping: 1 }),
  });
  expect(expandedNodes("ping", mutual, 100)).toBeNull();
  expect(expandedNodes("pong", mutual, 100)).toBeNull();
});

test("a call the costs do not describe copies nothing", () => {
  const module = costs({ wrapper: cost(5, { scr_runtime: 3 }) });
  expect(expandedNodes("wrapper", module, 100)).toBe(5);
});

test("a chain past the budget stops at the budget, not at the end of the chain", () => {
  const module = new CountingCosts(chain(1000, 2));
  expect(expandedNodes("c1000", module, 400)).toBeNull();
  // A body two nodes long leaves the budget after 200 of them; reaching all
  // 1,000 would mean descending without counting the bodies above.
  expect(module.reads).toBeLessThanOrEqual(400);
});

test("a chain longer than the JS call stack fits when its budget allows", () => {
  // 20,000 frames would exhaust the default stack of a recursive walk.
  expect(expandedNodes("c20000", chain(20_000, 1), 20_000)).toBe(20_000);
});

/** The size a plain recursion reports for the same graph: no early stop
 * unless a body's own size already passes the budget. */
function recursiveExpandedNodes(
  name: string,
  module: ReadonlyMap<string, InlineCost>,
  budget: number,
): number | null {
  const path = new Set<string>();
  const visit = (current: string): number | null => {
    if (path.has(current)) return null;
    const body = module.get(current);
    if (body === undefined) return 0;
    path.add(current);
    let total = body.nodes;
    for (const [callee, count] of body.calls) {
      const sub = visit(callee);
      if (sub === null) {
        path.delete(current);
        return null;
      }
      total += sub * count;
    }
    path.delete(current);
    return total <= budget ? total : null;
  };
  return visit(name);
}

test("the walk agrees with a plain recursion on small graphs", () => {
  let seed = 7;
  const next = (bound: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % bound;
  };
  for (let round = 0; round < 300; round++) {
    const size = 1 + next(7);
    const module = new Map<string, InlineCost>();
    for (let body = 0; body < size; body++) {
      const calls: Record<string, number> = {};
      for (let site = next(4); site > 0; site--) calls[`b${next(size)}`] = 1 + next(3);
      module.set(`b${body}`, cost(1 + next(5), calls));
    }
    const budget = next(40);
    for (const name of module.keys())
      expect(expandedNodes(name, module, budget), `${name} of round ${round}`).toBe(
        recursiveExpandedNodes(name, module, budget),
      );
  }
});
