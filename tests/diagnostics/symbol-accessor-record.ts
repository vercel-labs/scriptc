/* A symbol-keyed accessor has no record slot. The refusal names the member
 * (`[brand]`), not only the interface. The class-derived interface is refused
 * on canary too (SC2001); this fixture pins the named member. */
const brand: unique symbol = Symbol("brand");
class Base {
  value = 1;
}
interface Boxed extends Base {
  get [brand](): number;
}
export function read(box: Boxed): number {
  return box.value + box[brand];
}
console.log(read({ value: 1 } as Boxed));
