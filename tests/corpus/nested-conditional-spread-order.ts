// Conditional spreads keep source order with the fields around them: an
// earlier field is overwritten by the spread, a later field overwrites the
// spread, and a record-variable leaf contributes its own keys only.
type Rec = { a: number; b?: string; c?: string; d?: string };
function merge(mode: number): Rec {
  return {
    a: 1,
    b: "before",
    ...(mode === 0
      ? { b: "spread-zero" }
      : mode === 1
        ? mode === 1
          ? { b: "inner-one", c: "inner-c" }
          : { d: "inner-d" }
        : {}),
    c: "after",
  };
}
for (let mode = 0; mode <= 2; mode++) {
  const r = merge(mode);
  console.log("m", mode, r.a, r.b ?? "-", r.c ?? "-", r.d ?? "-");
}

function between(mode: number): Rec {
  return {
    a: 2,
    ...(mode === 0 ? {} : mode === 1 ? { b: "one" } : mode === 2 ? { c: "two" } : { b: "many", c: "many" }),
    b: "tail",
    d: "tail-d",
  };
}
for (let mode = 0; mode <= 3; mode++) {
  const r = between(mode);
  console.log("b", mode, r.a, r.b ?? "-", r.c ?? "-", r.d ?? "-");
}
