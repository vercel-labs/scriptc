import type { IrModule } from "./ir.js";
import { typeKey } from "./ir.js";
import { everyStmtList } from "./traverse.js";

/** One shared array conversion of an element type: the union whose element
 * ops it installs and the element type's arm in that union. */
export interface RetargetedView {
  unionId: string;
  tag: number;
}

/** Element keys whose arrays a shared array conversion may have retyped to a
 * union's element ops (the module's arrayRetype nodes: the identity array
 * conversion keeps the array and installs the union's dispatch), each with
 * the conversions that retype it, in module order. A narrow view of such an
 * array can release an element that the wide view stored as another arm, so
 * the release has to go through the array's own element ops rather than the
 * narrow view's static destructor, and a narrow read checks the element's arm
 * before it uses the element as the narrow type. */
export function findRetargetedElements(
  mod: IrModule,
): ReadonlyMap<string, readonly RetargetedView[]> {
  const views = new Map<string, RetargetedView[]>();
  for (const fn of mod.functions) {
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e) => {
        if (
          e.kind === "arrayRetype" &&
          e.value.type.kind === "array" &&
          e.value.type.elem.kind !== "dyn"
        ) {
          const key = typeKey(e.value.type.elem);
          const list = views.get(key);
          const view = { unionId: e.unionId, tag: e.tag };
          if (list === undefined) views.set(key, [view]);
          else if (!list.some((seen) => seen.unionId === view.unionId && seen.tag === view.tag))
            list.push(view);
        }
        return true;
      },
    });
  }
  return views;
}
