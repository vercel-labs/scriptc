// A seed must never vanish into a constructor that cannot pass it to Map:
// a ctor-less chain into the Map root, and a declared super() with arguments
// into a ctor-less Map root, are refused by name.
class Seeded extends Map<string, number> {}
class Middle extends Seeded {}
const seeded = new Middle([['a', 1]]);
console.log(seeded.size);

class Root extends Map<string, number> {}
class Forward extends Root {
  constructor(entries: readonly (readonly [string, number])[]) {
    super(entries);
  }
}
const forwarded = new Forward([['a', 1]]);
console.log(forwarded.size);
