// Promise.all reads an iterable one entry at a time and resolves each entry
// before it advances, so a thenable whose getter grows the set still has its
// new entries read. The array-drain form would have snapshot the set first.
const input = new Set();
class Grow {
  get then() {
    input.add("late");
    return undefined;
  }
}
input.add(new Grow());
const result = await Promise.all(input);
console.log(result.length, result[1]);

// The entry the getter adds may be a promise of its own.
const more = new Set();
class AddPromise {
  get then() {
    more.add(Promise.resolve("added"));
    return undefined;
  }
}
more.add(new AddPromise());
const grown = await Promise.all(more);
console.log(grown.length, grown[1]);
