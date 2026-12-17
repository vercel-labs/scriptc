import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../src/index.js";

/** Whether compiling `source` keeps the plain-function 'new.target' refusal. */
function refuses(source: string): boolean {
  const dir = mkdtempSync("/tmp/scriptc-new-target-");
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const { coverage } = analyze(entry);
    expect(coverage.preflightFailed).toBe(false);
    return coverage.diagnostics.some((d) => d.code === "SC1090");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A factory that returns a function reading `new.target`. */
const factory = `
function make(): () => boolean {
  function inner(): boolean {
    return new.target === undefined;
  }
  return inner;
}
`;

test.each([
  [
    "a second variable alias",
    `${factory}
const first = make();
const second = first;
console.log(new (second as unknown as new () => boolean)());`,
  ],
  [
    "the factory's .call()",
    `${factory}
const first = make.call(undefined);
console.log(new (first as unknown as new () => boolean)());`,
  ],
  [
    "a parenthesized .call()",
    `${factory}
const first = (make.call)(undefined);
console.log(new (first as unknown as new () => boolean)());`,
  ],
  [
    "an alias of the factory",
    `${factory}
const factory = make;
const first = factory();
console.log(new (first as unknown as new () => boolean)());`,
  ],
  [
    "a bound alias",
    `${factory}
const first = make();
const bound = first.bind(null);
console.log(new (bound as unknown as new () => boolean)());`,
  ],
] as const)("a returned function reached through %s stays constructible", (_name, source) => {
  expect(refuses(source)).toBe(true);
});

test("a returned function reached only through aliases keeps the fold", () => {
  expect(
    refuses(`${factory}
const first = make();
const second = first;
console.log(second(), make()());`),
  ).toBe(false);
});

test("a returned function only called through .call() keeps the fold", () => {
  expect(
    refuses(`${factory}
const first = make.call(undefined);
console.log(first());`),
  ).toBe(false);
});
