import { expect, test } from "vitest";
import type { ClassInfo } from "./lower-classes.js";
import type { Lowerer } from "./lowerer.js";
import { layoutIdenticalAncestor } from "./constructor-returns.js";

/** `%Error` and `views` member-less program subclasses of it, the shape
 * whose constructors may return an existing Error. `reads` counts how often
 * a class's methods are read, a measure of how much of the hierarchy each
 * eligibility check walks. */
function errorHierarchy(views: number): {
  lowerer: Lowerer;
  root: ClassInfo;
  views: ClassInfo[];
  reads: { methods: number };
} {
  const reads = { methods: 0 };
  const fields = [{ name: "message" }, { name: "stack" }];
  const def = (name: string, extra: object = {}): object => {
    const methods: string[] = [];
    return {
      name,
      fields,
      ...extra,
      get methods() {
        reads.methods++;
        return methods;
      },
    };
  };
  const root = {
    def: def("%Error", { runtime: true }),
    base: null,
    decl: null,
    subclasses: [] as ClassInfo[],
  } as unknown as ClassInfo;
  const classes = new Map<string, ClassInfo>([["%Error", root]]);
  const list: ClassInfo[] = [];
  for (let i = 0; i < views; i++) {
    const view = {
      def: def(`View${i}`),
      base: root,
      decl: { members: { nodes: [] } },
      subclasses: [],
    } as unknown as ClassInfo;
    root.subclasses.push(view);
    classes.set(view.def.name, view);
    list.push(view);
  }
  return {
    lowerer: { classes, ancestorReturnMemo: null } as unknown as Lowerer,
    root,
    views: list,
    reads,
  };
}

test("an Error subclass that adds nothing answers its runtime ancestor", () => {
  const { lowerer, root, views } = errorHierarchy(3);
  for (const view of views) expect(layoutIdenticalAncestor(lowerer, view)).toBe(root);
  // A class registered later that overrides a member of the ancestor's
  // chain makes every view ineligible: the memoized facts follow it.
  const overriding = {
    def: { name: "Overriding", fields: root.def.fields, methods: ["get:message"] },
    base: root,
    decl: { members: { nodes: [] } },
    subclasses: [],
  } as unknown as ClassInfo;
  root.subclasses.push(overriding);
  (lowerer.classes as Map<string, ClassInfo>).set("Overriding", overriding);
  for (const view of views) expect(layoutIdenticalAncestor(lowerer, view)).toBeNull();
});

test("eligibility checks walk an Error hierarchy once, not once per subclass", () => {
  const work = (count: number): number => {
    const { lowerer, views, reads } = errorHierarchy(count);
    // Each view asks once per constructor return; two returns each.
    for (let round = 0; round < 2; round++)
      for (const view of views) layoutIdenticalAncestor(lowerer, view);
    return reads.methods;
  };
  const small = work(500);
  const large = work(2000);
  expect(large).toBeLessThan(small * 6);
});
