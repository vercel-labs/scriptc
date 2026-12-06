// A factory returning its inner closures in an object literal stores them at
// the declared signatures. The return arm can be wider at run time (an array
// element read carries undefined), so a signature adapter re-tags it; when
// the closure never reads `this` the adapter calls it statically. A closure
// that does read `this` keeps its receiver.
function createTypeahead(options: { timeout?: number } = {}) {
  const timeout = options.timeout ?? 500;
  let query = "";
  function find(values: readonly string[], labelOf: (value: string) => string, current: string, key: string): string | null {
    if (key.length === 0) return null;
    query = key;
    const at = values.indexOf(current);
    for (let step = 0; step < values.length; step++) {
      const value = values[(Math.max(0, at) + step) % values.length];
      if (labelOf(value).startsWith(query)) return value;
    }
    return null;
  }
  function reset(): void {
    query = "";
  }
  return { find, reset, timeout };
}
const typeahead = createTypeahead();
const found = typeahead.find(["a", "b"], (value) => value, "", "a");
typeahead.reset();
console.log(found, typeahead.timeout);

function createArrows(base: number) {
  const add = (n: number): number => base + n;
  const zero = (): number => base;
  return { add, zero };
}
const arrows = createArrows(10);
console.log(arrows.add(5), arrows.zero());

function createReceiverUser() {
  function get(this: { v: number }): number {
    return this.v;
  }
  return { get };
}
console.log(createReceiverUser().get.call({ v: 7 }));
