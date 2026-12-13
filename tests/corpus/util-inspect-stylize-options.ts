import { inspect, type InspectOptionsStylized } from "node:util";

const styled: InspectOptionsStylized = {
  stylize: (text, type) => `<${type}:${text}>`,
  breakLength: 20,
};
const value = { alpha: "aaaaaaaaaa", beta: [1, 2] };

console.log("styled", inspect(value, styled));
console.log("colors win", inspect({ a: 1 }, { colors: true, stylize: styled.stylize } as any));

const depth = 1;
console.log("depth", inspect({ a: { b: { c: 1 } }, d: 2 }, { depth, stylize: styled.stylize } as any));

const descending = (a: string, b: string) => b.localeCompare(a);
console.log("sorted", inspect({ b: 1, a: 2, c: 3 }, { sorted: descending }));
console.log("sorted styled", inspect({ b: 1, a: 2 }, { sorted: descending, stylize: styled.stylize } as any));

const count = { stylize: () => 17 };
console.log("verbatim", typeof inspect(123, count as any), typeof inspect("ab", count as any), inspect([1], count as any));

const shorthand: InspectOptionsStylized = {
  stylize(text, type) {
    return `${type}:${text}`;
  },
};
console.log("shorthand stylize", inspect({ a: 1 }, shorthand));

const ordered = {
  sorted(a: string, b: string) {
    return b.localeCompare(a);
  },
};
console.log("shorthand sorted", inspect({ a: 1, b: 2 }, ordered));

try {
  inspect(1, { stylize: "text" } as any);
} catch (error: any) {
  console.log("bad stylize", error.name, error.message);
}

for (const supplied of [null, undefined, 0, false]) {
  try {
    console.log("falsy stylize", supplied, inspect(42, { stylize: supplied } as any));
  } catch (error: any) {
    console.log("falsy stylize", supplied, error.name, error.message);
  }
}

for (const target of [[1, 2], { a: [1, 2] }, new Uint8Array([1, 2])]) {
  try {
    console.log("bad stylize composite", inspect(target as any, { stylize: "text" } as any));
  } catch (error: any) {
    console.log("bad stylize composite", error.name, error.code, error.message);
  }
}

const thrower = {
  stylize(text: string) {
    if (text === "2") throw new RangeError("style boom");
    return text;
  },
};
try {
  console.log("throwing stylize", inspect([1, 2, 3], thrower as any));
} catch (error: any) {
  console.log("throwing stylize", error.name, error.message);
}

let calls = 0;
const reentrant = (a: string, b: string) => {
  calls += 1;
  inspect({ deep: [a, b, { c: [1, 2, 3] }] }, { depth: 5, stylize: (text: string) => text } as any);
  return a.localeCompare(b);
};
console.log("reentrant sorted", inspect({ z: 3, a: 1, c: 2 }, { sorted: reentrant }));
console.log("reentrant calls", calls > 0, calls >= 2);

const shared = { deep: { list: [1, 2, 3] } };
let sameCalls = 0;
const sameEvery = (a: string, b: string) => {
  sameCalls += 1;
  console.log("reentrant same", sameCalls, inspect(shared, { depth: 4 }));
  return a.localeCompare(b);
};
console.log("reentrant same sorted", inspect({ z: 3, a: 1, c: 2 }, { sorted: sameEvery }));

class Resilient {
  [Symbol.for("nodejs.util.inspect.custom")]() {
    try {
      inspect([1, 2], { stylize: () => { throw new Error("inner boom"); } } as any);
    } catch {
      return "ok";
    }
    return "missed";
  }
}
const resilient = new Resilient();
console.log("resilient custom", inspect(resilient), inspect(resilient, { stylize: (text: string) => `<${text}>` } as any));

class Repeat {
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return "repeat";
  }
}
const repeated = new Repeat();
let rendered = 0;
for (let i = 0; i < 200; i++) {
  if (inspect(repeated, { stylize: (text: string) => text } as any) === "repeat") rendered += 1;
}
console.log("repeat stylize", rendered);
