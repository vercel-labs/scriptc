const key = Symbol("counter");
class Counter {
  static [key] = 0;
}
Counter[key] = 1;
class Sub extends Counter {}
Sub[key] = 2;
console.log(Counter[key], Sub[key]);
const view = Counter;
console.log(Reflect.get(view, key), key in Sub);
