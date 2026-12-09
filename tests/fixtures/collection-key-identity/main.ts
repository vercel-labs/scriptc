/* A dynamic collection key must keep one identity with the value the program
 * holds: the conversion adopts the value as a live capsule of the key built
 * from it, so a later insertion or lookup of the same value answers the same
 * key. A frozen dynamic object cannot be adopted, so the conversion refuses
 * the key instead of storing a copy the program's other name does not share.
 * Node accepts the insertion, so this stays a runtime refusal rather than a
 * compile-time one. */
type Layer = { parent: Layer | null; order: number };

function store(value: any): void {
  const set = new Set<Layer>();
  try {
    set.add(value);
    console.log("stored", set.size, set.has(value));
  } catch (error: any) {
    console.log("refused", error.name, error.code, error.message);
  }
}

/* A conversion that throws while it reads the source — a getter that throws
 * on a class instance held as a dynamic value — keeps its own error; the key
 * refusal must not replace it. */
class Explosive {
  parent: Layer | null = null;
  get order(): number {
    throw new Error("getter boom");
  }
}

store(Object.freeze(JSON.parse('{"parent":null,"order":1}')));
store(new Explosive());
store(JSON.parse('{"parent":null,"order":1}'));

/* An array whose native callback loop is running on this thread cannot be
 * adopted in place: the suspended loop reads its dynamic payload. The key
 * conversion must not report the copy as adopted, so it refuses with SC2020
 * instead of storing a key the program's other name will not match. */
const active: any = [1, 2, 3];
const activeSet = new Set<number[]>();
try {
  active.forEach(function (): void {
    activeSet.add(active);
  });
} catch (error: any) {
  console.log("refused", error.name, error.code, error.message);
}
console.log("active key", activeSet.size, activeSet.has(active));

/* The same value converted into a typed slot keeps the copy while the loop
 * runs: only a collection key has to keep the one identity. */
active.forEach(function (): void {
  const copy = active as number[];
  console.log("copy", copy.join(","));
});
