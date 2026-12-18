// One literal with a conditional spread that carries an undeclared key and
// another that carries only declared keys, in several orders: every
// undeclared key Node's object holds survives (JSON.stringify, Object.keys,
// console), and declared keys fill their slots, last contributor winning.

type Entry = { name: string; note?: string; level?: number };

function widthFirst(name: string, a: boolean, b: boolean): Entry {
  return { name, ...(a && { extra: "x" }), ...(b && { note: "n" }) };
}
function declaredFirst(name: string, a: boolean, b: boolean): Entry {
  return { name, ...(b ? { note: "n" } : {}), ...(a ? { extra: 1, level: 2 } : {}) };
}
function interleaved(name: string, a: boolean, b: boolean, c: boolean): Entry {
  return {
    ...(c && { level: 1 }),
    name,
    ...(a && { tag: "t", level: 5 }),
    note: "fixed",
    ...(b ? { note: "override" } : {}),
    ...(c ? {} : { trailing: true }),
  };
}

const flags = [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const;
for (const [a, b] of flags) {
  const w = widthFirst("w", a, b);
  const d = declaredFirst("d", a, b);
  console.log(JSON.stringify(w), Object.keys(w).join(","), w.note ?? "-");
  console.log(JSON.stringify(d), Object.keys(d).join(","), d.level ?? "-");
  for (const c of [false, true]) {
    const i = interleaved("i", a, b, c);
    console.log(JSON.stringify(i), Object.keys(i).join(","), i.note, i.level ?? "-");
  }
}
console.log(widthFirst("x", true, true));
console.log([declaredFirst("y", true, false)]);

// The conditions run once each, in order, and a carrier's values only when
// its condition is truthy.
const log: string[] = [];
function step<T>(label: string, v: T): T {
  log.push(label);
  return v;
}
type Pair = { first: number; second?: number };
function ordered(x: number): Pair {
  return {
    first: step("first", 1),
    ...(step("c1", x > 0) && { second: step("second", 2) }),
    ...(step("c2", x > 1) && { more: step("more", 3) }),
  };
}
for (const x of [0, 1, 2]) {
  log.length = 0;
  console.log(JSON.stringify(ordered(x)), log.join(","));
}
