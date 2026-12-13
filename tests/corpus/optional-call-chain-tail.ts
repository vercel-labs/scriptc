// A direct call chained on an optional call — `f?.()(arg)` — is the TAIL of
// that chain: when the guarded callee is nullish the whole chain answers
// undefined, exactly as `x?.trim().toLowerCase()` does, instead of calling
// undefined (Node's TypeError). The chained call's own arguments stay lazy
// on the short-circuit, a present callee's nullish result still reaches the
// chain and throws there, and the guard folds away for a never-nullish
// callee.

type Inner = (n: number) => string;
type Outer = () => Inner;

function pick(ok: boolean): Outer | undefined {
  return ok ? () => (n: number) => `v${n}` : undefined;
}

const present = pick(true);
const absent = pick(false);
console.log(`present: ${present?.()(1)}`);
console.log(`absent: ${absent?.()(1)}`);
console.log(`absent is undefined: ${absent?.()(2) === undefined}`);
console.log(`absent typeof: ${typeof absent?.()(3)}`);

// A checked-dynamic callee (`any` — the JavaScript spelling) short-circuits
// the chained call too.
const dynamicPresent: any = present;
const dynamicAbsent: any = absent;
console.log(`dyn present: ${dynamicPresent?.()(4)}`);
console.log(`dyn absent: ${dynamicAbsent?.()(5)}`);

// A required method that answers the called function, then a guarded call.
type Holder = { get?: (n: number) => Inner };
function holder(ok: boolean): Holder {
  return ok ? { get: (n: number) => (m: number) => `m${n + m}` } : {};
}
console.log(`method present: ${holder(true).get?.(1)(10)}`);
console.log(`method absent: ${holder(false).get?.(1)(10)}`);

// Two guards in one spine: the optional receiver and the guarded call.
type Box = { make: (n: number) => Inner };
function box(ok: boolean): Box | undefined {
  return ok ? { make: (n: number) => (m: number) => `b${n * m}` } : undefined;
}
console.log(`nested present: ${box(true)?.make?.(2)(3)}`);
console.log(`nested absent: ${box(false)?.make?.(2)(3)}`);

// An element step in the guarded spine: `a?.[0](n)`.
function list(ok: boolean): Inner[] | undefined {
  return ok ? [(n: number) => `e${n}`] : undefined;
}
console.log(`element present: ${list(true)?.[0](4)}`);
console.log(`element absent: ${list(false)?.[0](4)}`);

// The chained call's arguments run only on the present path, in order.
let evals = 0;
function arg(): number {
  evals++;
  return 7;
}
const absentArgs = absent?.()(arg());
console.log("absent args:", absentArgs, "evals:", evals);
const presentArgs = present?.()(arg());
console.log("present args:", presentArgs, "evals:", evals);

// A present callee that answers a non-function reaches the chained call and
// throws Node's catchable TypeError there, as the unguarded spelling does.
type MaybeOuter = (() => any) | undefined;
function nullPick(ok: boolean): MaybeOuter {
  return ok ? () => null : undefined;
}
const nullResult = nullPick(true);
try {
  console.log(`null result: ${nullResult?.()(8)}`);
} catch (err) {
  console.log(`null result throws TypeError: ${err instanceof TypeError}`);
}
console.log(`null absent: ${nullPick(false)?.()(8)}`);

// A never-nullish callee keeps the plain call: the guard folds away.
const always: Outer = () => (n: number) => `a${n}`;
console.log(`always: ${always?.()(9)}`);
