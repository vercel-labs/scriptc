// An Array subclass declared inside a function: its instances are arrays, its
// inherited methods build results through its own constructor, and its fields
// come along on those results.
function run(): string {
  class Numbers extends Array<number> {
    tag = "n";

    constructor(length = 0) {
      super(length);
    }
  }

  const a = new Numbers(0);
  a.push(1, 2, 3);
  const mapped = a.map((x) => x * 2);
  const filtered = a.filter((x) => x > 1);
  const sliced = a.slice(1, 3);
  const concatenated = a.concat([9]);
  const flattened = [a, a].flat();
  const spread = [...a];
  let total = 0;
  for (const value of a) total += value;
  return [
    a.length,
    a.join(","),
    mapped.join(","),
    filtered.join(","),
    sliced.join(","),
    concatenated.join(","),
    flattened.length,
    spread.join(","),
    total,
    Array.isArray(a),
    Array.isArray(mapped),
    a instanceof Numbers,
    mapped instanceof Numbers,
    a.tag,
    (mapped as Numbers).tag,
    String(new Numbers(2).length),
  ].join("|");
}

function twice(): string {
  const make = (): number[] => {
    class Pair extends Array<number> {}
    const pair = new Pair();
    pair.push(1, 2);
    return pair;
  };
  return make().map((x) => x + 10).join(",");
}

console.log(run());
console.log(twice());
