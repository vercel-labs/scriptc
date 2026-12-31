// A Map subclass's method override cannot be skipped: the inherited lowering
// reads the hidden storage, so a call through an ancestor-typed value while a
// subclass declares get() is refused by name.
class Base extends Map<string, number> {}
class Sub extends Base {
  get(key: string): number | undefined {
    return 42;
  }
}
const view: Base = new Sub();
console.log(view.get('a'));
