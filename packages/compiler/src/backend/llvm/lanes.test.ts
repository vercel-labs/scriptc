/* Lane loop emission (planning rules are in ir/lane-plans.test.ts, behavior is
 * in tests/harness/lane-loops.test.ts): a planned loop gets a vector entry
 * guard and a lane loop ahead of the scalar loop, the vector width comes from
 * the target, and a build without the plan flag emits neither. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import type { TargetCpu } from "../target-cpu.js";

// The repository root is five directories up. Four is `packages/`: the
// outputs then went to `packages/node_modules/.cache`, and the first run in a
// checkout created `packages/node_modules`, a directory every build's module
// resolution probes on its way up from the compiler's ambient declarations.
// A build running beside that first run saw an input appear and did not
// publish its cache entry, which failed the cache tests that then expected a
// hit (prepare.test.ts, executable-cache.test.ts).
const repoRoot = join(import.meta.dirname, "../../../../..");
if (!existsSync(join(repoRoot, "pnpm-workspace.yaml")))
  throw new Error(`${repoRoot} is not the repository root`);
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const saved = { plan: process.env["SCRIPTC_LANES_PLAN"], cache: process.env["SCRIPTC_NO_CACHE"] };

afterEach(() => {
  for (const [key, value] of [
    ["SCRIPTC_LANES_PLAN", saved.plan],
    ["SCRIPTC_NO_CACHE", saved.cache],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

interface EmitOptions {
  plan?: string;
  targetCpu?: TargetCpu;
}

async function emittedLlvm(
  name: string,
  source: string,
  options: EmitOptions = {},
): Promise<string> {
  if (options.plan === undefined) delete process.env["SCRIPTC_LANES_PLAN"];
  else process.env["SCRIPTC_LANES_PLAN"] = options.plan;
  process.env["SCRIPTC_NO_CACHE"] = "1";
  const key = createHash("sha256")
    .update(`${options.plan}\0${options.targetCpu}\0${source}`)
    .digest("hex")
    .slice(0, 16);
  const outDir = join(cacheDir, `lanes-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.ts`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    backend: "llvm",
    ...(options.targetCpu === undefined ? {} : { targetCpu: options.targetCpu }),
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(result.llvmPath, "utf8");
}

function body(llvm: string, name: string): string {
  const start = llvm.search(new RegExp(`^define internal [^\\n]*@${name}[.(]`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  return llvm.slice(start, llvm.indexOf("\n}\n", start));
}

const SOURCE = `type Numbers = Uint8Array | Uint16Array;

function sum(a: Numbers): number {
  let t = 0;
  for (let i = 0; i < a.length; i++) t += a[i]!;
  return t;
}

function count(a: Numbers, limit: number): number {
  let c = 0;
  for (let i = 0; i < a.length; i++) if (a[i]! >= limit) c++;
  return c;
}

const a: Numbers = new Uint16Array(8);
console.log(sum(a), count(a, 3));
`;

test("a planned sum loads vectors and widens them to i64 lanes", async () => {
  const llvm = await emittedLlvm("sum", SOURCE, { plan: "sum" });
  const fn = body(llvm, "sc_bf_sum");
  // One arm per element type, both arm copies get a lane loop.
  expect(fn).toMatch(/load <4 x i8>, ptr [^,]+, align 1/);
  expect(fn).toMatch(/load <4 x i16>, ptr [^,]+, align 1/);
  expect(fn).toMatch(/zext <4 x i8> [^ ]+ to <4 x i64>/);
  expect(fn).toMatch(/zext <4 x i16> [^ ]+ to <4 x i64>/);
  expect(fn).toMatch(/add <4 x i64> [^ ]+, [^ ]+/);
  expect(fn).toMatch(/store <4 x i64> [^,]+, ptr %s\d+/);
});

test("the sum's entry guard bounds the element count by the element width", async () => {
  const llvm = await emittedLlvm("bounds", SOURCE, { plan: "sum" });
  const fn = body(llvm, "sc_bf_sum");
  // 2^45 elements of u8, 2^37 of u16: every partial sum stays below 2^53.
  expect(fn).toMatch(/icmp ult i64 [^,]+, 35184372088832/);
  expect(fn).toMatch(/icmp ult i64 [^,]+, 137438953472/);
  expect(fn).not.toMatch(/icmp ult i64 [^,]+, 2097152/);
});

test("the guard asks the run-time toggle and needs one whole vector", async () => {
  const llvm = await emittedLlvm("guard", SOURCE, { plan: "sum" });
  const fn = body(llvm, "sc_bf_sum");
  expect(fn).toMatch(/load i32, ptr @sc_lanes/);
  expect(fn).toMatch(/icmp ne i32 [^,]+, 0/);
  expect(fn).toMatch(/icmp uge i64 [^,]+, 4/);
  expect(fn).toMatch(/and i64 [^,]+, -4/);
});

test("the lane loop leaves the counter at its limit for the scalar loop", async () => {
  const llvm = await emittedLlvm("limit", SOURCE, { plan: "sum" });
  const fn = body(llvm, "sc_bf_sum");
  // The header loads the counter, the body advances it by one vector, and the
  // exit adds the lanes to the accumulator's slot and branches on.
  expect(fn).toMatch(/lane\.b\d*:/);
  expect(fn).toMatch(/add nuw i64 [^,]+, 4/);
  // The reduction reads the lane accumulator after the last group: the exit
  // block loads the slot, not a value from the loop's head.
  const exit = fn.match(/\nlane\.x\d*:\n([\s\S]*?)\n(?=[A-Za-z_.][\w.]*:|\})/)![1]!;
  expect(exit).toMatch(/load <4 x i64>, ptr %s\d+/);
  expect(exit.match(/extractelement <4 x i64>/g)).toHaveLength(4);
  expect(exit).toMatch(/sitofp i64 [^ ]+ to double/);
  expect(exit).toMatch(/fadd double %t\d+, %t\d+/);
  expect(exit).toMatch(/store double [^,]+, ptr %sc_l_t_0/);
});

test("a planned count compares lanes against a splat and widens the mask", async () => {
  const llvm = await emittedLlvm("count", SOURCE, { plan: "count" });
  const fn = body(llvm, "sc_bf_count");
  expect(fn).toMatch(/insertelement <4 x i8> poison, i8 [^,]+, i32 0/);
  expect(fn).toMatch(/shufflevector <4 x i8> [^,]+, <4 x i8> poison, <4 x i32> zeroinitializer/);
  expect(fn).toMatch(/insertelement <4 x i16> poison, i16 [^,]+, i32 0/);
  // u8 and u16 are unsigned, so the element test is unsigned.
  expect(fn).toMatch(/icmp uge <4 x i8> [^,]+, %t\d+/);
  expect(fn).toMatch(/icmp uge <4 x i16> [^,]+, %t\d+/);
  expect(fn).toMatch(/zext <4 x i1> [^ ]+ to <4 x i64>/);
});

test("a count's limit must be an exact integer in the element range", async () => {
  const llvm = await emittedLlvm("exact", SOURCE, { plan: "count" });
  const fn = body(llvm, "sc_bf_count");
  expect(fn).toMatch(/fcmp oge double [^,]+, 0\.0/);
  expect(fn).toMatch(/fcmp olt double [^,]+, 256\.0/);
  expect(fn).toMatch(/fcmp olt double [^,]+, 65536\.0/);
  expect(fn).toMatch(/fptosi double [^ ]+ to i64/);
  expect(fn).toMatch(/fcmp oeq double [^,]+, %[A-Za-z_.][\w.]*/);
});

// The frontend refuses an x86-64 target-cpu on a non-x86-64 target (SC3002),
// so these level names only compile where the host is the target.
test.skipIf(process.arch !== "x64")(
  "the target's vector width decides the lane count",
  async () => {
    const v3 = await emittedLlvm("v3", SOURCE, { plan: "sum", targetCpu: "x86-64-v3" });
    expect(body(v3, "sc_bf_sum")).toMatch(/load <8 x i16>, ptr [^,]+, align 1/);
    const v4 = await emittedLlvm("v4", SOURCE, { plan: "sum", targetCpu: "x86-64-v4" });
    expect(body(v4, "sc_bf_sum")).toMatch(/load <16 x i16>, ptr [^,]+, align 1/);
    const v2 = await emittedLlvm("v2", SOURCE, { plan: "sum", targetCpu: "x86-64-v2" });
    expect(body(v2, "sc_bf_sum")).toMatch(/load <4 x i16>, ptr [^,]+, align 1/);
  },
);

test("a build without the plan flag emits no lane code and no toggle", async () => {
  const llvm = await emittedLlvm("plain", SOURCE);
  expect(llvm).not.toMatch(/@sc_lanes/);
  expect(llvm).not.toMatch(/lane\./);
  expect(llvm).not.toMatch(/<(4|8|16) x i(8|16|32|64)>/);
});

test("only the shapes the plan flag names are lowered", async () => {
  const sums = await emittedLlvm("sum-only", SOURCE, { plan: "sum" });
  expect(body(sums, "sc_bf_sum")).toMatch(/load <4 x i16>/);
  expect(body(sums, "sc_bf_count")).not.toMatch(/load <4 x i16>/);
  const counts = await emittedLlvm("count-only", SOURCE, { plan: "count" });
  expect(body(counts, "sc_bf_sum")).not.toMatch(/load <4 x i16>/);
  expect(body(counts, "sc_bf_count")).toMatch(/load <4 x i16>/);
});

const STORE_SOURCE = `type Bytes3 = Uint8Array | Uint8ClampedArray | Int8Array;
type Halves = Uint16Array | Int16Array;

function fill(a: Bytes3, v: number): void {
  for (let i = 0; i < a.length; i++) a[i] = v;
}

function ramp(a: Bytes3): void {
  for (let i = 0; i < a.length; i++) a[i] = i * 2;
}

function shift(a: Halves): void {
  for (let i = 0; i < a.length; i++) a[i] = i + 70000;
}

function scale(a: Bytes3, k: number): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! * k;
}

function narrow(a: Float32Array, k: number): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! * k;
}

function clamp(a: Uint8ClampedArray, k: number): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! * k;
}

function ratio(a: Bytes3, k: number): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! / k;
}

function frac(a: Bytes3): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! * 2.5;
}

function square(a: Bytes3, n: number): void {
  const k = n | 0;
  for (let i = 0; i < a.length; i++) a[i] = k * k;
}

const b = new Uint8Array(8);
fill(b, 1);
ramp(b);
scale(b, 2);
const h = new Uint16Array(8);
shift(h);
const f = new Float32Array(8);
narrow(f, 0.5);
const c = new Uint8ClampedArray(8);
clamp(c, 2);
ratio(b, 2);
frac(b);
square(b, 3);
console.log(b[0], h[0], f[0], c[0]);
`;

test("a planned store writes whole vectors and advances the counter", async () => {
  const llvm = await emittedLlvm("store", STORE_SOURCE, { plan: "store" });
  const fn = body(llvm, "sc_bf_fill");
  expect(fn).toMatch(/lane\.b\d*:/);
  expect(fn).toMatch(/store <4 x i8> [^,]+, ptr [^,]+, align 1/);
  expect(fn).toMatch(/add nuw i64 [^,]+, 4/);
  // The lane loop's exit falls through to the loop's own copies, which write
  // the elements the lanes left.
  expect(fn).toMatch(/store i8 [^,]+, ptr %\w+/);
});

test("an exact integer value is stored from its integer lanes", async () => {
  const llvm = await emittedLlvm("store-int", STORE_SOURCE, { plan: "store" });
  // `i * 2`: the counter and the literal are exact integers, so the lanes
  // multiply them and truncate to the element. The entry test bounds the
  // value below 2^53, where the integer and the double are the same number.
  const ramp = body(llvm, "sc_bf_ramp");
  expect(ramp).toMatch(/mul nsw <4 x i64> [^,]+, [^,]+/);
  expect(ramp).toMatch(/trunc <4 x i64> [^ ]+ to <4 x i8>/);
  expect(ramp).toMatch(/uitofp i64 [^ ]+ to double/);
  expect(ramp).toMatch(/fmul double %\w+, %\w+/);
  expect(ramp).toMatch(/fcmp olt double %\w+, 9007199254740992\.0/);
  // `i + 70000`: the sum is exact below the same bound.
  const shift = body(llvm, "sc_bf_shift");
  expect(shift).toMatch(/add nsw <4 x i64> [^,]+, [^,]+/);
  expect(shift).toMatch(/trunc <4 x i64> [^ ]+ to <4 x i16>/);
  expect(shift).toMatch(/fcmp olt double %\w+, 9007199254740992\.0/);
});

test("exact integer lanes whose product can pass 2^53 stay scalar", async () => {
  const llvm = await emittedLlvm("store-square", STORE_SOURCE, { plan: "store" });
  // `k * k`: both operands are exact integers, so the lanes compute the exact
  // product, while the scalar body above 2^53 stores the rounded double's low
  // bits. The lanes are kept only where the entry test bounds the product.
  const fn = body(llvm, "sc_bf_square");
  expect(fn).toMatch(/mul nsw <4 x i64> [^,]+, [^,]+/);
  expect(fn).toMatch(/fmul double %\w+, %\w+/);
  expect(fn).toMatch(/fcmp olt double %\w+, 9007199254740992\.0/);
});

test("an element's product takes ToUint32's direct lanes", async () => {
  const llvm = await emittedLlvm("store-scale", STORE_SOURCE, { plan: "store" });
  const fn = body(llvm, "sc_bf_scale");
  expect(fn).toMatch(/load <4 x i8>, ptr [^,]+, align 1/);
  expect(fn).toMatch(/fmul <4 x double> [^,]+, [^,]+/);
  // The entry test bounds the value by the element's widest and the factor's
  // magnitude; below 2^63 the lanes convert directly, with no per-vector
  // range test and no bit path.
  expect(fn).toMatch(/fneg double [^ ]+/);
  expect(fn).toMatch(/fmul double (?:128\.0, %\w+|%\w+, 128\.0)/);
  expect(fn).toMatch(/fcmp olt double [^,]+, 9223372036854775808\.0/);
  expect(fn).toMatch(/fptosi <4 x double> [^ ]+ to <4 x i64>/);
  expect(fn).toMatch(/trunc <4 x i64> [^ ]+ to <4 x i32>/);
  expect(fn).not.toMatch(/bitcast <4 x i1>/);
  expect(fn).not.toMatch(/shl <4 x i64>/);
});

test("a fractional literal keeps the double route", async () => {
  const llvm = await emittedLlvm("store-frac", STORE_SOURCE, { plan: "store" });
  const fn = body(llvm, "sc_bf_frac");
  expect(fn).toMatch(/fmul <4 x double> [^,]+, [^,]+/);
  // 2.5 is not an exact integer, so the value is not built from the integer
  // lanes; the lanes convert the product directly, below the entry bound.
  expect(fn).toMatch(/fptosi <4 x double> [^ ]+ to <4 x i64>/);
  expect(fn).not.toMatch(/i64 2\.5/);
});

test("a clamped element rounds and clamps the lanes", async () => {
  const llvm = await emittedLlvm("store-clamp", STORE_SOURCE, { plan: "store" });
  const fn = body(llvm, "sc_bf_clamp");
  expect(fn).toMatch(/insertelement <4 x double> poison, double 0\.0, i32 0/);
  expect(fn).toMatch(/insertelement <4 x double> poison, double 255\.0, i32 0/);
  expect(fn).toMatch(
    /call <4 x double> @llvm\.maximumnum\.v4f64\(<4 x double> [^,]+, <4 x double> %\w+\)/,
  );
  expect(fn).toMatch(
    /call <4 x double> @llvm\.minnum\.v4f64\(<4 x double> [^,]+, <4 x double> %\w+\)/,
  );
  expect(fn).toMatch(/call <4 x double> @llvm\.roundeven\.v4f64\(<4 x double> %\w+\)/);
  expect(fn).toMatch(/fptoui <4 x double> [^ ]+ to <4 x i32>/);
  expect(fn).toMatch(/trunc <4 x i32> [^ ]+ to <4 x i8>/);
});

test("a float store narrows the lanes and leaves the double alone", async () => {
  const llvm = await emittedLlvm("store-float", STORE_SOURCE, { plan: "store" });
  const narrow = body(llvm, "sc_bf_narrow");
  expect(narrow).toMatch(/fptrunc <4 x double> [^ ]+ to <4 x float>/);
  expect(narrow).toMatch(/store <4 x float> [^,]+, ptr [^,]+, align 1/);
  expect(narrow).not.toMatch(/fptosi/);
});

test("a store the lanes cannot reproduce keeps its scalar loop", async () => {
  const llvm = await emittedLlvm("store-refused", STORE_SOURCE, { plan: "store" });
  const fn = body(llvm, "sc_bf_ratio");
  expect(fn).not.toMatch(/lane\./);
  expect(fn).not.toMatch(/store <4 x i8>/);
});

test("the store shape alone does not lower a sum or a count", async () => {
  const llvm = await emittedLlvm("store-only", STORE_SOURCE, { plan: "store" });
  expect(body(llvm, "sc_bf_fill")).toMatch(/store <4 x i8>/);
  // No loop here reduces, so no lane accumulator is ever reduced out: the
  // reduction's vector load from the slot is the sum's and the count's mark.
  expect(llvm).not.toMatch(/load <4 x i64>, ptr %s/);
});

const DENSE_SOURCE = `function total(a: number[]): number {
  let t = 0;
  for (let i = 0; i < a.length; i++) t += a[i]!;
  return t;
}

function below(a: number[]): number {
  let c = 0;
  for (let i = 0; i < a.length; i++) if (a[i]! < 3) c++;
  // A non-integer write after the loop keeps the count in a double slot,
  // which is the slot the lane body folds into.
  c = Math.sqrt(c);
  return c;
}

function plain(a: number[]): number {
  let c = 0;
  for (let i = 0; i < a.length; i++) if (a[i]! < 3) c++;
  return c;
}

function ramp(dst: number[]): void {
  for (let i = 0; i < dst.length; i++) dst[i] = i * 2;
}

function fillIt(dst: number[], v: number): void {
  for (let i = 0; i < dst.length; i++) dst[i] = v;
}

function twice(dst: number[]): void {
  for (let i = 0; i < dst.length; i++) dst[i] = dst[i]! * 2;
}

function halves(dst: number[], k: number): void {
  for (let i = 0; i < dst.length; i++) dst[i] = dst[i]! / k;
}

const a = [1, 2, 3, 4, 5];
console.log(total(a), below(a), plain(a));
const d: number[] = new Array(8).fill(0);
fillIt(d, 3);
ramp(d);
twice(d);
halves(d, 2);
console.log(d.join(" "));
`;

test("a dense sum lanes the int32 slots of a number array", async () => {
  const llvm = await emittedLlvm("dense-sum", DENSE_SOURCE, { plan: "sum" });
  const fn = body(llvm, "sc_bf_total");
  // The storage kind is checked once: only int32 slots hold values an
  // integer sum is exact over.
  expect(fn).toMatch(/icmp eq i8 [^,]+, 7/);
  expect(fn).toMatch(/icmp ule i64 [^,]+, %t\d+/);
  expect(fn).toMatch(/icmp ult i64 [^,]+, 4194304/);
  expect(fn).toMatch(/load <4 x i32>, ptr [^,]+, align 1/);
  expect(fn).toMatch(/sext <4 x i32> [^ ]+ to <4 x i64>/);
});

test("a dense count compares int32 lanes against the exact limit", async () => {
  const llvm = await emittedLlvm("dense-count", DENSE_SOURCE, { plan: "count" });
  const fn = body(llvm, "sc_bf_below");
  expect(fn).toMatch(/icmp eq i8 [^,]+, 7/);
  expect(fn).toMatch(/fptosi double [^ ]+ to i64/);
  expect(fn).toMatch(/icmp slt <4 x i32> [^,]+, %t\d+/);
  expect(fn).toMatch(/zext <4 x i1> [^ ]+ to <4 x i64>/);
});

test("a count the integer locals hold keeps its scalar loop", async () => {
  const llvm = await emittedLlvm("dense-count-slot", DENSE_SOURCE, { plan: "count" });
  // The lane body stores a double count into the accumulator's slot; the
  // integer copies keep an int32 there, so their loops stay scalar.
  const fn = body(llvm, "sc_bf_plain");
  expect(fn).toMatch(/alloca i32 ; c/);
  expect(fn).not.toMatch(/lane\./);
});

test("a dense store writes whole vectors of doubles", async () => {
  const llvm = await emittedLlvm("dense-store", DENSE_SOURCE, { plan: "store" });
  const ramp = body(llvm, "sc_bf_ramp");
  // Double slots, checked once at the entry: the stored value is the
  // scalar body's own double.
  expect(ramp).toMatch(/icmp eq i8 [^,]+, 0/);
  expect(ramp).toMatch(/store <4 x double> [^,]+, ptr [^,]+, align 1/);
  expect(ramp).not.toMatch(/mul nsw <4 x i64>/);
  const twice = body(llvm, "sc_bf_twice");
  expect(twice).toMatch(/load <4 x double>, ptr [^,]+, align 1/);
  expect(twice).toMatch(/fmul <4 x double> [^,]+, [^,]+/);
  expect(twice).toMatch(/store <4 x double> [^,]+, ptr [^,]+, align 1/);
  // An invariant value is splatted from its own double slot.
  const fill = body(llvm, "sc_bf_fillIt");
  expect(fill).toMatch(/store <4 x double> [^,]+, ptr [^,]+, align 1/);
});

test("a dense store the lanes cannot reproduce keeps its scalar loop", async () => {
  const llvm = await emittedLlvm("dense-refused", DENSE_SOURCE, { plan: "store" });
  expect(body(llvm, "sc_bf_halves")).not.toMatch(/lane\./);
});

test("the toggle is read once at start-up, not per loop", async () => {
  const llvm = await emittedLlvm("toggle", SOURCE, { plan: "sum" });
  expect(llvm).toMatch(/@sc_lanes = internal global i32 1/);
  expect(llvm).toMatch(/define internal void @sc_lanes_init\(\)/);
  expect(llvm).toMatch(/declare ptr @getenv\(ptr\)/);
  expect(llvm).toMatch(/= call ptr @getenv\(ptr @sc_lanes_env\)/);
  expect(llvm.match(/call void @sc_lanes_init\(\)/g)).toHaveLength(1);
});

const OUTER_SOURCE = `class Pair {
  re: number;
  im: number;
  constructor(re: number, im: number) {
    this.re = re;
    this.im = im;
  }
  plus(o: Pair): Pair {
    return new Pair(this.re + o.re, this.im + o.im);
  }
  times(o: Pair): Pair {
    return new Pair(this.re * o.re - this.im * o.im, this.re * o.im + this.im * o.re);
  }
  norm(): number {
    return this.re * this.re + this.im * this.im;
  }
}

function row(size: number, limit: number, cim: number): number {
  let inside = 0;
  for (let x = 0; x < size; x++) {
    const c = new Pair((x / size) * 3 - 2, cim);
    let z = new Pair(0, 0);
    let n = 0;
    while (n < limit && z.norm() <= 4) {
      z = z.times(z).plus(c);
      n++;
    }
    if (n === limit) inside++;
  }
  return inside;
}

function rowAgain(size: number, limit: number, cim: number): number {
  let inside = 0;
  for (let x = 0; x < size; x++) {
    const c = new Pair((x / size) * 3 - 2, cim);
    let z = new Pair(0, 0);
    let n = 0;
    while (n < limit && z.norm() <= 4) {
      z = z.times(z).plus(c);
      n++;
    }
    if (n === limit) inside++;
  }
  return inside;
}

function numbers(size: number, limit: number, cim: number): number {
  let inside = 0;
  for (let x = 0; x < size; x++) {
    const cre = (x / size) * 3 - 2;
    let zr = 0;
    let zi = 0;
    let keep = 0;
    let n = 0;
    while (n < limit && zr * zr + zi * zi <= 4) {
      keep = zr;
      zr = zr * zr - zi * zi + cre;
      zi = 2 * keep * zi + cim;
      n++;
    }
    if (n === limit) inside++;
  }
  return inside;
}

function twoLoops(size: number, limit: number): number {
  let inside = 0;
  for (let x = 0; x < size; x++) {
    let n = 0;
    while (n < limit) n++;
    let m = 0;
    while (m < limit) m++;
    if (n + m === limit * 2) inside++;
  }
  return inside;
}

console.log(row(9, 20, -0.5), row(9.5, 3, 0.75), rowAgain(7.5, 5, -0.25));
console.log(numbers(9, 20, -0.5), numbers(9.5, 3, 0.75), twoLoops(5, 4));
`;

test("a planned outer row runs a group of rows and masks the lanes that stop", async () => {
  const llvm = await emittedLlvm("outer", OUTER_SOURCE, { plan: "outer" });
  const fn = body(llvm, "sc_f_row");
  // One group: the counter's vector, the row's own declarations, the masked
  // inner body, the count of rows that ran to the limit, and the advance.
  expect(fn).toMatch(/outer\.init\d+:/);
  expect(fn).toMatch(/outer\.g\d+:/);
  expect(fn).toMatch(/outer\.s\d+:/);
  expect(fn).toMatch(/outer\.b\d+:/);
  expect(fn).toMatch(/outer\.x\d+:/);
  expect(fn).toMatch(/outer\.done\d+:/);
  // The counter vector starts at the group's first row: the lane offsets are
  // built once and added to each lane's start.
  expect(fn).toMatch(/insertelement <4 x double> poison, double 0\.0, i32 0/);
  expect(fn).toMatch(/insertelement <4 x double> [^,]+, double 3\.0, i32 3/);
  expect(fn).toMatch(/fadd <4 x double> [^,]+, %t\d+/);
  // The inner loop's test is the lanes' own; a lane that fails takes no step.
  expect(fn).toMatch(/bitcast <4 x i1> [^,]+ to i4/);
  expect(fn).toMatch(/icmp ne i4 [^,]+, 0/);
  expect(fn).toMatch(/select <4 x i1> [^,]+, <4 x double>/);
  // The row's constant and its carried instance are per-lane slots.
  expect(fn).toMatch(/alloca <4 x double> ; lane c\.re/);
  expect(fn).toMatch(/alloca <4 x double> ; lane z\.im/);
  expect(fn).toMatch(/alloca <4 x double> ; lane n/);
});

test("the outer row's guard bounds the start, the bound and the accumulator", async () => {
  const llvm = await emittedLlvm("outer-guard", OUTER_SOURCE, { plan: "outer" });
  const fn = body(llvm, "sc_f_row");
  // One whole group, then the run-time toggle, then the counter's start and
  // the accumulator as exact integers below 2^45.
  expect(fn).toMatch(/fadd double [^,]+, 4\.0/);
  expect(fn).toMatch(/fcmp ole double [^,]+, 0x42C0000000000000/);
  expect(fn).toMatch(/load i32, ptr @sc_lanes/);
  expect(fn).toMatch(/fptosi double [^ ]+ to i64/);
  expect(fn).toMatch(/sitofp i64 [^ ]+ to double/);
  // Negative zero is not an exact integer here: the round trip would turn its
  // bits into positive zero without the comparison noticing.
  expect(fn).toMatch(/bitcast double [^ ]+ to i64/);
  expect(fn).toMatch(/icmp eq i64 [^,]+, -9223372036854775808/);
  // The count the handler leaves: the mask is widened and summed once per
  // group, then added to the accumulator's own slot.
  expect(fn).toMatch(/zext <4 x i1> [^,]+ to <4 x i64>/);
  expect(fn.match(/extractelement <4 x i64>/g)!.length).toBeGreaterThanOrEqual(4);
  expect(fn).toMatch(/fadd double [^,]+, [^,]+\n\s*store double [^,]+, ptr %sc_l_inside_0/);
});

// Same as the inner row's test above: these level names only compile where
// the host is the target (the frontend refuses them elsewhere with SC3002).
test.skipIf(process.arch !== "x64")(
  "the target's vector width decides the row's lane count",
  async () => {
    const v3 = await emittedLlvm("outer-v3", OUTER_SOURCE, {
      plan: "outer",
      targetCpu: "x86-64-v3",
    });
    expect(body(v3, "sc_f_row")).toMatch(/bitcast <8 x i1> [^,]+ to i8/);
    expect(body(v3, "sc_f_row")).toMatch(/alloca <8 x double> ; lane z\.re/);
    const v4 = await emittedLlvm("outer-v4", OUTER_SOURCE, {
      plan: "outer",
      targetCpu: "x86-64-v4",
    });
    expect(body(v4, "sc_f_row")).toMatch(/bitcast <16 x i1> [^,]+ to i16/);
    expect(body(v4, "sc_f_row")).toMatch(/alloca <16 x double> ; lane z\.re/);
    const v2 = await emittedLlvm("outer-v2", OUTER_SOURCE, {
      plan: "outer",
      targetCpu: "x86-64-v2",
    });
    expect(body(v2, "sc_f_row")).toMatch(/bitcast <4 x i1> [^,]+ to i4/);
  },
);

test("rows the lane body cannot take keep their scalar loops", async () => {
  const llvm = await emittedLlvm("outer-refused", OUTER_SOURCE, { plan: "outer" });
  // A row of plain numbers has its counter in an integer register, and a row
  // with two inner loops has no single inner test to mask.
  expect(body(llvm, "sc_f_numbers")).not.toMatch(/outer\./);
  expect(body(llvm, "sc_f_twoLoops")).not.toMatch(/outer\./);
  // The row is planned once: both functions that carry it lower it.
  expect(body(llvm, "sc_f_rowAgain")).toMatch(/outer\.g\d+:/);
});

test("a row's chained initializers read their slots instead of inlining the chain", async () => {
  const plain = body(
    await emittedLlvm("outer-chain-plain", OUTER_SOURCE, { plan: "outer" }),
    "sc_f_row",
  );
  // Eight declarations that each reuse the previous temp, feeding the row's
  // constant. Inlining every initializer's tree into the next would make the
  // row grow by a factor with each line.
  const chain = ["    let t0 = (x / size) * 3 - 2;"];
  for (let i = 1; i <= 8; i++) chain.push(`    let t${i} = t${i - 1} * t${i - 1} + t${i - 1} + 1;`);
  const source = OUTER_SOURCE.replace(
    "    const c = new Pair((x / size) * 3 - 2, cim);",
    [...chain, "    const c = new Pair(t8, cim);"].join("\n"),
  );
  const fn = body(await emittedLlvm("outer-chain", source, { plan: "outer" }), "sc_f_row");
  expect(fn).toMatch(/outer\.g\d+:/);
  // Each temp is one lane slot, and the next temp's value loads the slot the
  // earlier declaration stored, in that order.
  const slot = (name: string): string => {
    const found = fn.match(new RegExp(`%(\\w+) = alloca <4 x double> ; lane ${name}\\n`));
    if (found === null) throw new Error(`no lane slot for ${name}`);
    return found[1]!;
  };
  const seven = slot("t7"),
    eight = slot("t8");
  const firstLoad = fn.indexOf(`load <4 x double>, ptr %${seven}`);
  const lastStore = fn.indexOf(`ptr %${eight}`);
  expect(firstLoad).toBeGreaterThanOrEqual(0);
  expect(lastStore).toBeGreaterThan(firstLoad);
  // The chain costs a fixed few lines per declaration: the row stays close to
  // the plain row's size instead of multiplying it.
  expect(fn.length).toBeLessThan(plain.length * 2);
});

test("the other shapes alone do not lower an outer row", async () => {
  const llvm = await emittedLlvm("outer-other", OUTER_SOURCE, { plan: "sum,count,store" });
  expect(body(llvm, "sc_f_row")).not.toMatch(/outer\./);
  expect(llvm).not.toMatch(/bitcast <4 x i1>/);
});
