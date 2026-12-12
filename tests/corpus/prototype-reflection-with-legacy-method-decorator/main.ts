// @tsc-legacy-decorators
// A legacy (`experimentalDecorators`) method decorator on a class whose
// prototype is also reflected through an untyped value: the full prototype
// view keeps the slot's original-value registration, so the decorator
// lowering and the reflection coexist.
function plusOne(target: object, key: string, descriptor: PropertyDescriptor): void {
  const original = descriptor.value as (this: object) => number;
  descriptor.value = function (this: object): number {
    return original.call(this) + 1;
  };
}

class Counter {
  base = 10;

  @plusOne
  step(): number {
    return this.base;
  }
}

const counter = new Counter();
const proto: any = (counter as any).constructor.prototype;
console.log(counter.step(), Object.getOwnPropertyNames(proto).join(","));
console.log(Object.getOwnPropertyDescriptor(proto, "step")!.enumerable);
