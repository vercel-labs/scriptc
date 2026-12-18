// A Map held in an array whose element type carries an undefined arm: a
// guard narrows the element, and the first key/value read must lower on the
// narrowed map (the array element's lowered value is still the union).
const maps = [new Map<string, number>(), undefined];

if (maps[0] !== undefined) {
  maps[0].set("a", 1);
  maps[0].set("b", 2);
  console.log(`key: ${String(maps[0].keys().next().value)}`);
  console.log(`value: ${String(maps[0].values().next().value)}`);
}

if (maps[1] !== undefined) {
  console.log("unreachable second map");
}

const empty = [new Map<string, number>()];
if (empty[0] !== undefined) {
  console.log(`empty: ${String(empty[0].keys().next().value)}`);
}

console.log("done");
