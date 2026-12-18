import type { IrModule } from "./ir.js";
import { typeKey } from "./ir.js";
import { everyStmtList } from "./traverse.js";

/** Element keys whose arrays a shared array conversion may have retyped to a
 * union's element ops (the module's arrayRetype nodes: the identity array
 * conversion keeps the array and installs the union's dispatch). A narrow
 * view of such an array can release an element that the wide view stored as
 * another arm, so the release has to go through the array's own element ops
 * rather than the narrow view's static destructor. */
export function findRetargetedElementKeys(mod: IrModule): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const fn of mod.functions) {
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e) => {
        if (
          e.kind === "arrayRetype" &&
          e.value.type.kind === "array" &&
          e.value.type.elem.kind !== "dyn"
        )
          keys.add(typeKey(e.value.type.elem));
        return true;
      },
    });
  }
  return keys;
}
