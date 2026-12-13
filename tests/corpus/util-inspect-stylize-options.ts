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
