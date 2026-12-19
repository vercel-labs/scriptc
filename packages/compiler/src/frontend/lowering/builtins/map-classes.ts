/* Classes declared `extends Map`.
 *
 * A class that extends the builtin Map carries the same storage a plain
 * Map does in a hidden field, `%map`, which is the first slot of its
 * layout. super() builds that map (from the constructor argument's
 * supported seeds) and the inherited Map methods a subclass does not
 * declare lower over the field, exactly as they lower over a Map value.
 * The instance is otherwise an ordinary compiled class: its own fields
 * and methods follow the hidden slot, and `instanceof Map` is true.
 *
 * The supported constructor seeds are the ones `new Map(...)` supports
 * natively (lowerMapSeedNew): nullish values, arrays of [key, value]
 * pairs, [K, V][] values, and matching collections or their iterators.
 * Any other iterable keeps a named refusal. */
import type { ClassInfo } from "../lower-classes.js";

/** The hidden field holding the map storage of a class declared `extends
 * Map`, the first field of its layout. */
export const MAP_STORE_FIELD = "%map";

/** The class declared `extends Map` at the root of `info`'s base chain, or
 * null. */
export function mapRootOf(info: ClassInfo | null | undefined): ClassInfo | null {
  for (let c = info ?? null; c; c = c.base) if (c.extendsMap) return c;
  return null;
}

/** The Map.prototype methods a class declared `extends Map` inherits and a
 * subclass does not declare. Methods whose Node behavior also observes the
 * instance identity (forEach's third argument, a returned `this`, the
 * iterator protocol) are not in this set: those lower at their call sites
 * only when the class declares them, and an inherited use keeps a named
 * refusal instead of a silently weaker answer. */
const MAP_INHERITED_METHODS: ReadonlySet<string> = new Set([
  "get",
  "set",
  "has",
  "delete",
  "clear",
  "keys",
  "values",
  "entries",
]);

export function isMapInheritedMethod(name: string): boolean {
  return MAP_INHERITED_METHODS.has(name);
}

/** Whether `info` inherits the Map member `name`: its class chain is rooted
 * at a class declared `extends Map` and no class in the chain declares it. */
export function mapInheritedMember(info: ClassInfo, name: string): boolean {
  if (mapRootOf(info) === null || !isMapInheritedMethod(name)) return false;
  // Any declaration in the chain owns the member: an ordinary method, an
  // accessor for it (a `get has()` shadows the inherited method and Node
  // runs the getter), a generic or implicit-monomorphized method (an untyped
  // npm-static JavaScript body), or a field.
  for (let c: ClassInfo | null = info; c; c = c.base)
    if (
      c.methods.has(name) ||
      c.methods.has(`get:${name}`) ||
      c.methods.has(`set:${name}`) ||
      c.genericMethods?.has(name) ||
      c.genericMethods?.has(`get:${name}`) ||
      c.genericMethods?.has(`set:${name}`) ||
      c.fields.has(name)
    )
      return false;
  return true;
}
