/* A descriptor pre-dispatch lowers the fs call's arguments to choose an arm,
 * and the form that takes the call lowers them again when it declines. The
 * lowering requests are counted here (lower-exprs's attempt counter, the one
 * the chain scaling tests read): a declined dispatch must leave every
 * argument lowered once, so the cost of a call whose descriptor and encoding
 * are both nested reads is the sum of their own costs, and each further
 * level of nesting adds a constant. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze, compile } from "@scriptc/compiler";
import {
  countLoweringsByNode,
  setLowerExprAttemptsFloor,
  takeLowerExprAttemptsPeak,
} from "../src/frontend/lowering/lower-exprs.js";
import { takeKeptOperandKeeps } from "../src/frontend/lowering/lowerer.js";

const directory = mkdtempSync(join(tmpdir(), "scriptc-fs-descriptor-"));
let previousFloor: number;

beforeAll(() => {
  // Out of the way of the per-node budget: this measures what a dispatch
  // costs, and the fence that budget raises is a different test's subject.
  previousFloor = setLowerExprAttemptsFloor(20_000_000);
});

afterAll(() => {
  setLowerExprAttemptsFloor(previousFloor);
  rmSync(directory, { recursive: true, force: true });
});

/** `depth` nested reads whose descriptor is a numeric coercion: the shape a
 * UTF-8 read declines, since the path arm answers a string and a number is
 * not boxable into it. */
function numericReads(depth: number): string {
  let expression = 'fs.readFileSync("f.txt", "utf8")';
  for (let i = 0; i < depth; i++) expression = `fs.readFileSync(Number(${expression}), "utf8")`;
  return expression;
}

/** A JavaScript source whose `f` returns `body`, with `p` untyped so a
 * descriptor it holds is the value the pre-dispatch has to decide on. */
function program(body: string): string {
  return `const fs = require("node:fs");\n/** @param {any} p */\nfunction f(p) {\n  ${body}\n}\nconsole.log(typeof f);\n`;
}

interface Counted {
  /** Every lowering request the returned statement made. */
  readonly lowerings: number;
  /** Operands a probe handed to the forms that follow. */
  readonly keeps: number;
}

/** Writes `body` as the statement of `f` and counts one lowering of it. */
function count(body: string): Counted {
  const name = `case-${count.cases++}`;
  const entry = join(directory, `${name}.cjs`);
  writeFileSync(entry, program(body));
  takeLowerExprAttemptsPeak();
  takeKeptOperandKeeps();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return { lowerings: takeLowerExprAttemptsPeak(), keeps: takeKeptOperandKeeps() };
}
count.cases = 0;

test("a declined descriptor dispatch lowers each argument once", () => {
  for (const depth of [2, 4, 6]) {
    const descriptor = count(`return fs.readFileSync(Number(${numericReads(depth)}), "utf8");`);
    const encoding = count(`return fs.readFileSync(p, ${numericReads(depth)});`);
    const both = count(
      `return fs.readFileSync(Number(${numericReads(depth)}), ${numericReads(depth)});`,
    );
    // The descriptor is a declaration-producing operand, so the probe keeps
    // it for the form that takes the call instead of leaving it to
    // lowerOperand, which repeats what declares something.
    expect(descriptor.keeps).toBeGreaterThan(0);
    // Its encoding is a second nested read: the call costs the two reads'
    // lowerings and the call around them, never the descriptor twice.
    expect(both.lowerings).toBeLessThanOrEqual(descriptor.lowerings + encoding.lowerings + 4);
  }
});

test("each further level of a numeric descriptor costs the same lowerings", () => {
  const short = count(`return fs.readFileSync(Number(${numericReads(4)}), "utf8");`);
  const middle = count(`return fs.readFileSync(Number(${numericReads(8)}), "utf8");`);
  const long = count(`return fs.readFileSync(Number(${numericReads(12)}), "utf8");`);
  expect(middle.lowerings).toBeGreaterThan(short.lowerings);
  expect(long.lowerings - middle.lowerings).toBeLessThanOrEqual(
    (middle.lowerings - short.lowerings) * 1.25,
  );
});

/** A JavaScript source whose `f` returns `body`, with `enc` and `enc2`
 * answering the literal "utf8" for any string: an encoding operand that is a
 * nested read's whole subtree and still types the read as a string, so the
 * descriptor pre-dispatch declines with that operand staged. */
function encodedProgram(body: string): string {
  return [
    `const fs = require("node:fs");`,
    `/** @param {string} x\n * @returns {"utf8"} */`,
    `function enc(x) {\n  return x.length >= 0 ? "utf8" : "utf8";\n}`,
    `/** @param {string} x\n * @returns {"utf8"} */`,
    `function enc2(x) {\n  return x.length > 0 ? "utf8" : "utf8";\n}`,
    `/** @param {any} p */`,
    `function f(p) {\n  ${body}\n}`,
    `console.log(typeof f, typeof enc, typeof enc2);`,
    "",
  ].join("\n");
}

/** Operands lowerExpr lowers each time they are asked for instead of
 * keeping them (isCheapOperand): identifiers and string literals. */
function isCheap(key: string): boolean {
  return /^("[^"]*"|[A-Za-z_$][\w$]*)@\d+$/.test(key);
}

/** Compiles `body` as the statement of `f` to IR and answers the operands
 * lowered more than once, with the IR. */
async function repeatedLowerings(body: string): Promise<{ repeated: string[]; ir: string }> {
  const name = `case-${count.cases++}`;
  const entry = join(directory, `${name}.cjs`);
  writeFileSync(entry, encodedProgram(body));
  countLoweringsByNode(true);
  let lowerings: ReadonlyMap<string, number>;
  let result: Awaited<ReturnType<typeof compile>>;
  try {
    result = await compile(entry, {
      outputKind: "ir",
      outDir: directory,
      outPath: join(directory, `${name}.json`),
    });
  } finally {
    lowerings = countLoweringsByNode(false);
  }
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const repeated = [...lowerings]
    .filter(([key, times]) => times > 1 && !isCheap(key))
    .map(([key, times]) => `${times}x ${key}`);
  return { repeated, ir: readFileSync(result.artifact.path, "utf8") };
}

test("a declined dispatch lowers each operand at most once, parenthesized or not", async () => {
  const inner = numericReads(2);
  for (const body of [
    `return fs.readFileSync(Number(${inner}), enc(${inner}));`,
    // The probe keeps the descriptor as written; the typed read that takes
    // the call after the decline asks for it without its parentheses.
    `return fs.readFileSync((Number(${inner})), "utf8");`,
    // The same for a staged encoding, at one and two levels of parentheses.
    `return fs.readFileSync(Number(${inner}), (enc(${inner})));`,
    `return fs.readFileSync((Number(${inner})), ((enc(${inner}))));`,
    // A conditional encoding: the typed read lowers it into its string
    // destination (lowerTernary), which the handoff answers since the probe's
    // lowering already has that type.
    `return fs.readFileSync(Number(${inner}), p ? enc(${inner}) : enc2(${inner}));`,
    `return fs.readFileSync(Number(${inner}), (p ? enc(${inner}) : (enc2(${inner}))));`,
  ]) {
    const { repeated, ir } = await repeatedLowerings(body);
    // Every read declined: no descriptor dispatch is left in the module,
    // and the typed descriptor read took each call.
    expect(ir).not.toContain('"fs.readFdDyn"');
    expect(ir).toContain('"fs.readFdEncoded"');
    expect(repeated, body).toEqual([]);
  }
}, 120_000);

test("an accepted write dispatch lowers its data and options once", async () => {
  // A write's path arm answers nothing, so the pre-dispatch takes the call:
  // the descriptor arm and the path arm both read the staged arguments, and
  // nothing lowers them a second time.
  const data = numericReads(2);
  for (const [body, descriptorArm, pathArm] of [
    [`fs.writeFileSync(p, ${data}, "utf8");`, "fs.writeFdDyn", "fs.writeFileSync"],
    [
      `fs.writeFileSync(p, "data", { encoding: enc(${data}) });`,
      "fs.writeFdOptionsDyn",
      "fs.writeFileSync",
    ],
    [
      `fs.writeFileSync(p, (${data}), { encoding: (enc(${data})) });`,
      "fs.writeFdOptionsDyn",
      "fs.writeFileSync",
    ],
    [`fs.appendFileSync(p, (${data}));`, "fs.writeFdDyn", "fs.appendFileSync"],
  ]) {
    const { repeated, ir } = await repeatedLowerings(body!);
    // Accepted: the call runs Node's run-time question over both arms.
    expect(ir, body).toContain(`"${descriptorArm}"`);
    expect(ir, body).toContain(`"${pathArm}"`);
    expect(repeated, body).toEqual([]);
  }
}, 120_000);
