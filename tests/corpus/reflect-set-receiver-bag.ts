// Reflect.set(target, key, value, receiver) defines the property on the
// RECEIVER, not on the target. When the target is a plain object and the
// receiver is a class instance, the instance's property bag must survive the
// unused-bag elision: the property lives there.
class Box {
  n = 0;
  label(): string {
    return "box";
  }
}
const target: Record<string, unknown> = {};
const box: any = new Box();
Reflect.set(target, "extra", 7, box);
console.log(Object.keys(target).length, box.extra, JSON.stringify(box));

class Plain {}
const receiverPlain: any = new Plain();
const target2: Record<string, unknown> = {};
Reflect.set(target2, "kept", "v", receiverPlain);
console.log(receiverPlain.kept, target2.kept === undefined);

const defined: Record<string, unknown> = {};
Reflect.defineProperty(defined, "k", { value: 5, enumerable: true });
console.log(defined.k);
