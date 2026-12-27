// A nested conditional spread into a declared record: every leaf spreads its
// own keys where it appears, merged with the fields the literal writes.
type Opt = { outPath: string; targetCpu?: "baseline" | "x86-64-v3" };
type Raw = string | undefined;
function fail(message: string): never {
  throw new Error(message);
}
function hostCpu(): "baseline" | "x86-64-v3" | null {
  return "baseline";
}
function build(raw: Raw): Opt {
  return {
    outPath: "x",
    ...(raw === undefined
      ? {}
      : raw === "native"
        ? { targetCpu: hostCpu() ?? fail("unknown") }
        : { targetCpu: raw as "baseline" | "x86-64-v3" }),
  };
}
console.log(build(undefined).targetCpu ?? "unset");
console.log(build("native").targetCpu ?? "unset");
console.log(build("x86-64-v3").targetCpu ?? "unset");

type Rec = { a: number; b?: string; c?: string; d?: string };
function deep(mode: number): Rec {
  return {
    a: 3,
    ...(mode < 0
      ? {}
      : mode === 0
        ? {}
        : mode === 1
          ? { b: "1" }
          : mode === 2
            ? { c: "2" }
            : mode === 3
              ? { d: "3" }
              : mode === 4
                ? mode > 3
                  ? { d: "4" }
                  : { b: "no" }
                : { b: "x", d: "x" }),
  };
}
for (let mode = 0; mode <= 5; mode++) {
  const r = deep(mode);
  console.log("d", mode, r.b ?? "-", r.c ?? "-", r.d ?? "-");
}

function guarded(mode: number): Rec {
  return {
    a: 4,
    ...(mode > 0 && (mode > 2 ? { d: "z" } : { b: "y" })),
  };
}
for (let mode = 0; mode <= 3; mode++) {
  const r = guarded(mode);
  console.log("g", mode, r.b ?? "-", r.d ?? "-");
}

const left: Rec = { a: 10, b: "left" };
const right: Rec = { a: 20, c: "right" };
function reference(which: number): Rec {
  return {
    a: 99,
    ...(which === 1 ? left : which === 2 ? right : which === 3 ? undefined : {}),
  };
}
for (let which = 0; which <= 3; which++) {
  const r = reference(which);
  console.log("r", which, r.a, r.b ?? "-", r.c ?? "-");
}
