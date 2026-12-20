/* An array converted to an array of a union (arrayRetype) stays one array
 * under the narrow name and the union's. A store through a dynamic view of
 * the union array is one the conversion cannot see, so the array can hold
 * another arm where the narrow name reads. A narrow read checks the arm of
 * the element before using it and stops with the element guard's trap
 * instead of reading the other arm with the narrow layout. Node reads
 * `undefined` there, so these programs intentionally diverge and are not
 * corpus cases (tests/corpus/union-array-dynamic-write-narrow-reads.ts pins
 * the reads that agree). */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const ELEMENT_TRAP =
  "scriptc: an array element read through a narrower view of the array holds a value of another type " +
  "(it was stored through a wider view of the same array)\n";

/** The workspace packages (`@scriptc/threads`) resolve from inside the
 * repository: `inRepo` builds there, under node_modules/.cache. */
const repoCache = join(import.meta.dirname, "../../../node_modules/.cache");

async function run(source: string, inRepo = false): Promise<ReturnType<typeof spawnSync>> {
  if (inRepo) mkdirSync(repoCache, { recursive: true });
  const dir = mkdtempSync(join(inRepo ? repoCache : tmpdir(), "scriptc-retargeted-reads-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const built = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize: process.env["SCRIPTC_SAN"] === "1",
    });
    if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
    return spawnSync(built.binaryPath, [], { timeout: 30_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RECORDS = `
interface A { a: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1 }];
const wide: (A | B)[] = narrow;
append(wide, { b: "x" });
console.log("first", narrow[0]!.a);
`;

function expectTrap(result: ReturnType<typeof spawnSync>, stdout: string): void {
  expect(result.error).toBeUndefined();
  expect(result.signal).toBe("SIGABRT");
  expect(result.stdout.toString()).toBe(stdout);
  expect(result.stderr.toString()).toBe(ELEMENT_TRAP);
}

test.skipIf(process.platform === "win32")(
  "an indexed narrow read of another arm stops at the element guard",
  async () => {
    expectTrap(await run(`${RECORDS}console.log(String(narrow[1]!.a));\n`), "first 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "a narrow for-of and callback read of another arm stop at the element guard",
  async () => {
    expectTrap(
      await run(`${RECORDS}for (const value of narrow) console.log("of", value.a);\n`),
      "first 1\nof 1\n",
    );
    expectTrap(
      await run(`${RECORDS}console.log(narrow.map((value) => value.a).join(","));\n`),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a narrow pop and a comparator sort of another arm stop at the element guard",
  async () => {
    expectTrap(await run(`${RECORDS}console.log(String(narrow.pop()!.a));\n`), "first 1\n");
    expectTrap(
      await run(`${RECORDS}narrow.sort((p, q) => p.a - q.a);\nconsole.log("sorted");\n`),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "class arms and an undefined element stop at the element guard",
  async () => {
    expectTrap(
      await run(`
class A { a: number; constructor(a: number) { this.a = a; } }
class B { b: string; constructor(b: string) { this.b = b; } }
const narrow: A[] = [new A(1)];
const wide: (A | B)[] = narrow;
Array.prototype.push.call(wide, new B("x"));
console.log("first", narrow[0]!.a);
console.log(String(narrow[1]!.a));
`),
      "first 1\n",
    );
    expectTrap(
      await run(`
interface A { a: number }
const narrow: A[] = [{ a: 1 }];
const wide: (A | undefined)[] = narrow;
Reflect.set(wide, 1, undefined);
console.log("first", narrow[0]!.a, String(wide[1]));
console.log(String(narrow[1]!.a));
`),
      "first 1 undefined\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "typed JSON.stringify of another arm stops at the element guard, dense, holey and sliced",
  async () => {
    expectTrap(await run(`${RECORDS}console.log(JSON.stringify(narrow));\n`), "first 1\n");
    expectTrap(
      await run(`${RECORDS}narrow.length = 4;\nconsole.log(JSON.stringify(narrow));\n`),
      "first 1\n",
    );
    expectTrap(await run(`${RECORDS}console.log(JSON.stringify(narrow.slice(1)));\n`), "first 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "dynamic views and stream sources of another arm stop at the element guard",
  async () => {
    // A live view's indexed read, then a materialized copy of the array.
    expectTrap(
      await run(
        `${RECORDS}function show(v: any): void { console.log(v.length, JSON.stringify(v[1])); }\nshow(narrow);\n`,
      ),
      "first 1\n",
    );
    expectTrap(
      await run(
        `${RECORDS}function show(v: any): void { console.log(v.length, JSON.stringify(v)); }\nshow(narrow.slice());\n`,
      ),
      "first 1\n",
    );
    expectTrap(
      await run(
        `import { Readable } from "node:stream";\n${RECORDS}Readable.from(narrow).on("data", (d: A) => console.log("data", d.a));\n`,
      ),
      "first 1\n",
    );
    expectTrap(
      await run(
        `${RECORDS}const reader = ReadableStream.from(narrow).getReader();\nasync function main(): Promise<void> {\n  for (;;) {\n    const r = await reader.read();\n    if (r.done) break;\n    console.log("chunk", r.value.a);\n  }\n}\nvoid main();\n`,
      ),
      // The stream reads one element per chunk: the A first, then the B.
      "first 1\nchunk 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a comparator sort checks the values its snapshot hands the comparator",
  async () => {
    // A holey array sorts a compacted snapshot (sortValues).
    expectTrap(
      await run(
        `${RECORDS}narrow.length = 4;\nnarrow.sort((p, q) => (p?.a ?? 0) - (q?.a ?? 0));\nconsole.log("sorted");\n`,
      ),
      "first 1\n",
    );
    // Holes never reach the comparator, and only A values do: no trap.
    const result = await run(`
interface A { a: number }
interface B { b: string }
function total(xs: readonly (A | B)[]): number {
  let s = 0;
  for (const x of xs) if ("a" in x) s += x.a;
  return s;
}
const holey: A[] = [{ a: 9 }, { a: 4 }];
console.log(total(holey));
holey.length = 4;
holey.sort((p, q) => (p?.a ?? 0) - (q?.a ?? 0));
console.log(JSON.stringify(holey));
`);
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe('13\n[{"a":4},{"a":9},null,null]\n');
  },
);

test.skipIf(process.platform === "win32")(
  "a connect lookup answer of another arm stops at the element guard",
  async () => {
    // The lookup answer thunk reads each record's `address` at the narrow
    // record's offset: it checks the record first. The program never
    // connects, so it needs no listener.
    expectTrap(
      await run(`
import * as net from "node:net";
interface Addr { address: string; family: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
const narrow: Addr[] = [{ address: "127.0.0.1", family: 4 }];
const wide: (Addr | B)[] = narrow;
append(wide, { b: "x" });
console.log("first", narrow[0]!.address);
const socket = net.connect({
  port: 9,
  host: "example.invalid",
  autoSelectFamily: true,
  lookup: (
    hostname: string,
    options: unknown,
    callback: (err: Error | null, addresses: Addr[]) => void,
  ) => {
    callback(null, narrow);
  },
});
socket.on("error", () => console.log("error"));
`),
      "first 127.0.0.1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a bulk transfer of another arm into a narrow container stops at the element guard",
  async () => {
    // Spreads, concat, splice insertion, flat copies and Set seeds move raw
    // slots into a container with the narrow element ops: the source's
    // elements are checked before the move.
    for (const transfer of [
      "const copy: A[] = [...narrow];\nconsole.log(copy.length);",
      "const into: A[] = [{ a: 5 }];\ninto.push(...narrow);\nconsole.log(into.length);",
      "const joined = [{ a: 5 }].concat(narrow);\nconsole.log(joined.length);",
      "const into: A[] = [{ a: 5 }];\ninto.unshift(...narrow);\nconsole.log(into.length);",
      "const into: A[] = [{ a: 5 }];\ninto.splice(1, 0, ...narrow);\nconsole.log(into.length);",
      "console.log(narrow.flat().length);",
      "console.log(new Set(narrow).size);",
    ])
      expectTrap(await run(`${RECORDS}${transfer}\n`), "first 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "transfers of a shared array's own arm and a comparator without parameters do not trap",
  async () => {
    const result = await run(`
interface A { a: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
function total(xs: readonly (A | B)[]): number {
  let s = 0;
  for (const x of xs) if ("a" in x) s += x.a;
  return s;
}
const clean: A[] = [{ a: 1 }, { a: 2 }];
console.log(total(clean));
const into: A[] = [{ a: 5 }];
into.push(...clean);
into.unshift(...clean);
into.splice(1, 0, ...clean);
console.log([...clean, ...into].length, into.concat(clean).length, new Set(clean).size);
const narrow: A[] = [{ a: 1 }];
const wide: (A | B)[] = narrow;
append(wide, { b: "x" });
narrow.sort(() => 0);
console.log("sorted", wide.length);
`);
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("3\n9 9 2\nsorted 2\n");
  },
);

test.skipIf(process.platform === "win32")(
  "flat() of an inner array holding another arm stops at the element guard",
  async () => {
    // flatOne reads each element of the receiver as an inner array and
    // moves that array's slots into a result with the narrow element ops.
    expectTrap(
      await run(
        `${RECORDS}const nested: A[][] = [narrow, [{ a: 2 }]];\nconsole.log(nested.flat().length);\n`,
      ),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "NULL stored through a nullable view stops at the element guard before a retain",
  async () => {
    // Map and closure retains do not accept NULL: the slot is checked first.
    expectTrap(
      await run(`
function append(values: any[], value: any): void { values.push(value); }
const narrow: Map<string, number>[] = [new Map([["k", 1]])];
const wide: (Map<string, number> | null)[] = narrow;
append(wide, null);
const keep: Map<string, number>[] = [];
for (let i = 0; i < narrow.length; i++) keep.push(narrow[i]!);
console.log("kept", keep.length);
`),
      "",
    );
    expectTrap(
      await run(`
function append(values: any[], value: any): void { values.push(value); }
const narrow: (() => number)[] = [() => 1];
const wide: ((() => number) | null)[] = narrow;
append(wide, null);
const keep: (() => number)[] = [];
keep.push(narrow[1]!);
console.log("kept", keep.length);
`),
      "",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "publishing an array holding another arm stops at the element guard",
  async () => {
    // scr_pub_arr hands each slot to the element's publish walker, which
    // reads it with the narrow record's layout.
    expectTrap(
      await run(
        `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1, tag: "t" }];
const wide: (A | B)[] = narrow;
append(wide, { b: 2 });
console.log("first", narrow[0]!.tag);
publish(narrow);
console.log("published");
`,
        true,
      ),
      "first t\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "the transfer check of a sparse array walks its present elements only",
  async () => {
    // Two billion holes before the B: a check that queried every index
    // would take tens of seconds; the present-element walk is immediate.
    const started = Date.now();
    expectTrap(
      await run(`
interface A { a: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1 }];
const wide: (A | B)[] = narrow;
narrow.length = 2_000_000_000;
append(wide, { b: "x" });
console.log("first", narrow[0]!.a, narrow.length);
console.log([{ a: 5 }].concat(narrow).length);
`),
      "first 1 2000000001\n",
    );
    expect(Date.now() - started).toBeLessThan(20_000);
  },
);

test.skipIf(process.platform === "win32")(
  "toSpliced with items holding another arm stops at the element guard",
  async () => {
    // The copy takes the receiver's element ops and the items' slots.
    expectTrap(
      await run(
        `${RECORDS}const other: A[] = [{ a: 5 }];\nconsole.log(other.toSpliced(1, 0, ...narrow).length);\n`,
      ),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a present undefined in a sparse shared array stops at the element guard",
  async () => {
    // The slot past the dense storage is present: its state, not a NULL
    // test, decides that, and the element check rejects the unit arm.
    expectTrap(
      await run(`
interface A { a: number }
function append(values: any[], value: any): void { values.push(value); }
function get(xs: A[], i: number): A | undefined { return xs[i]; }
const narrow: A[] = [{ a: 1 }];
const wide: (A | undefined)[] = narrow;
narrow.length = 2_000_000_000;
append(wide, undefined);
console.log("first", get(narrow, 0)?.a, narrow.length);
const e = get(narrow, 2_000_000_000);
console.log(e === undefined ? "missing" : String(e.a));
`),
      "first 1 2000000001\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "promise combinators over an array a nullable view wrote through settle without a crash",
  async () => {
    // A promise array converted to a nullable promise array is copied, so
    // the combinators see only promises; their entries are checked when the
    // conversion shares.
    const result = await run(`
function append(values: any[], value: any): void { values.push(value); }
const narrow: Promise<number>[] = [Promise.resolve(1)];
const wide: (Promise<number> | undefined)[] = narrow;
append(wide, undefined);
Promise.all(narrow).then((v) => console.log("all", v.length));
Promise.any(narrow).then((v) => console.log("any", v));
`);
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("all 1\nany 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "publishing an array whose foreign arm the runtime would skip stops at the element guard",
  async () => {
    // scr_pub_push skips NULL, the null sentinel and values already
    // published without calling the element walker: the array walker checks
    // every present slot first.
    expectTrap(
      await run(
        `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1, tag: "t" }];
const wide: (A | B)[] = narrow;
const b: B = { b: 2 };
publish(b);
append(wide, b);
console.log("first", narrow[0]!.tag);
publish(narrow);
console.log("published");
`,
        true,
      ),
      "first t\n",
    );
    expectTrap(
      await run(
        `
import { publish } from "@scriptc/threads";
function append(values: any[], value: any): void { values.push(value); }
const narrow: Map<string, number>[] = [new Map([["k", 1]])];
const wide: (Map<string, number> | null)[] = narrow;
append(wide, null);
console.log("first", narrow[0]!.size);
publish(narrow);
console.log("published");
`,
        true,
      ),
      "first 1\n",
    );
  },
);
