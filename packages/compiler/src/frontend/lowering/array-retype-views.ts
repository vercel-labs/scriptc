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
 *
 * A conversion also copies when the program stores into the wide view: its
 * slots can then hold another arm, and a narrow name that is still live
 * would read that arm with its own layout.
 */
import {
  typeKey,
  type IrExpr,
  type IrFunction,
  type IrType,
  type IrUnionDef,
} from "../../ir/ir.js";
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

/** Array methods that store or insert a value the wide view's element type
 * allows. A wide view that calls one can hold an arm the narrow element type
 * does not describe. The rest of the mutating set only moves or removes the
 * values already there (pop, shift, reverse, sort, copyWithin) or copies the
 * array (toReversed and the like, which Array.from's lowering uses), so none
 * of them can put another arm in a slot. */
const MUTATING_ARRAY_METHODS: ReadonlySet<string> = new Set([
  "push",
  "pushSpread",
  "unshift",
  "unshiftSpread",
  "splice",
  "spliceInsert",
  "fill",
]);

/** The element type keys of arrays the program itself stores into, through
 * any name: an element store, or a mutating array method on an array. The
 * conversion helpers `skip` build the copy a conversion falls back to, and
 * their element stores are that copy, not a name the program holds. */
function writtenElementKeys(
  functions: readonly IrFunction[],
  skip: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>();
  const note = (type: IrType): void => {
    if (type.kind === "array") keys.add(typeKey(type.elem));
  };
  for (const fn of functions) {
    if (skip.has(fn.name)) continue;
    /* A local an array literal fills is a new array the program built here:
     * its element stores are that array, not a write through a name another
     * conversion shares. */
    const literals = new Set<string>();
    const assigned = new Set<string>();
    everyStmtList(fn.body, {
      stmt: (stmt) => {
        if (stmt.kind === "varDecl" && stmt.init !== null && stmt.init.kind === "arrayLit")
          literals.add(stmt.localId);
        if (stmt.kind === "assign") assigned.add(stmt.localId);
        return true;
      },
      expr: () => true,
    });
    /* A local that a later assignment can point at another array keeps no
     * exemption: its stores can reach an array the program shares. */
    for (const id of assigned) literals.delete(id);
    everyStmtList(fn.body, {
      stmt: (stmt) => {
        if (
          stmt.kind === "arraySet" &&
          !(stmt.arr.kind === "varRef" && literals.has(stmt.arr.localId))
        )
          note(stmt.arr.type);
        return true;
      },
      expr: (e) => {
        if (e.kind === "arrIntrinsic" && MUTATING_ARRAY_METHODS.has(e.method))
          note(e.receiver.type);
        return true;
      },
    });
  }
  return keys;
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
  // An array a wide view stores into can hold an arm the narrow element type
  // does not describe, and a live narrow name would then read it with that
  // arm's layout: the conversion copies instead. A wide view that only reads,
  // or stores the narrow arm alone, keeps the source array's identity.
  const written = writtenElementKeys(functions, new Set(nodes.map((node) => node.expr.fallback)));
  let copies = 0;
  for (const fn of functions) {
    fn.body = transformStmtList(fn.body, {
      stmt: (stmt) => stmt,
      expr: (expr) => {
        if (expr.kind !== "arrayRetype" || expr.value.type.kind !== "array") return expr;
        const elem = typeKey(expr.value.type.elem);
        const destElem = expr.type.kind === "array" ? typeKey(expr.type.elem) : null;
        if (!multipleViews.has(elem) && (destElem === null || !written.has(destElem))) return expr;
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
