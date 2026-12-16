/* One element-ops descriptor per shared array.
 *
 * An array retyped to a union array (arrayRetype shares the source array)
 * carries ONE element-ops descriptor: the union's shape dispatch. Every
 * other name for the same array releases its elements through that
 * descriptor, which covers the union's arms — correct while the array only
 * ever holds those arms. Two different union views of one array type (the
 * same `A[]` cast to `(A | B)[]` and to `(A | C)[]` in one program) share
 * the array but need different dispatchers: whichever conversion ran last
 * installs its own, and the other view's arms are then freed with the wrong
 * descriptor (a leak or corruption). No single descriptor serves both, so
 * such conversions keep their copy; the copy scan reports SC6001 as it did
 * before. A program with one union view of the element type keeps the
 * shared array.
 */
import { typeKey, type IrExpr, type IrFunction, type IrUnionDef } from "../../ir/ir.js";
import { everyStmtList, transformStmtList } from "../../ir/traverse.js";
import type { Lowerer } from "./lowerer.js";

/** The arm set a shape union's release dispatch covers. Two views with the
 * same signature can share one dispatcher. */
function armSignature(def: IrUnionDef): string {
  return def.arms
    .map((arm) => `${arm.kind}:${typeKey(arm)}`)
    .sort()
    .join(",");
}

/** Puts the copy back into every arrayRetype whose element type is also
 * retyped to a different arm set elsewhere in the program. Returns the
 * number of conversions kept as copies. */
export function planArrayRetypeViews(lowerer: Lowerer, functions: IrFunction[]): number {
  const nodes: { expr: IrExpr & { kind: "arrayRetype" }; elem: string; signature: string }[] = [];
  for (const fn of functions)
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e) => {
        if (e.kind === "arrayRetype" && e.value.type.kind === "array") {
          const def = lowerer.unions.get(e.unionId);
          const elem = e.value.type.elem;
          if (def && elem.kind !== "dyn")
            nodes.push({ expr: e, elem: typeKey(elem), signature: armSignature(def) });
        }
        return true;
      },
    });
  if (nodes.length === 0) return 0;
  const signatures = new Map<string, Set<string>>();
  for (const node of nodes) {
    const set = signatures.get(node.elem);
    if (set) set.add(node.signature);
    else signatures.set(node.elem, new Set([node.signature]));
  }
  const multipleViews = new Set<string>();
  for (const [elem, set] of signatures) if (set.size > 1) multipleViews.add(elem);
  if (multipleViews.size === 0) return 0;
  let copies = 0;
  for (const fn of functions) {
    fn.body = transformStmtList(fn.body, {
      stmt: (stmt) => stmt,
      expr: (expr) => {
        if (expr.kind !== "arrayRetype" || expr.value.type.kind !== "array") return expr;
        if (!multipleViews.has(typeKey(expr.value.type.elem))) return expr;
        copies++;
        return {
          kind: "call",
          callee: expr.fallback,
          args: [expr.value],
          type: expr.type,
          loc: expr.loc,
        };
      },
    });
  }
  return copies;
}
