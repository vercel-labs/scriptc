type Expr =
  | { kind: "lit"; value: number }
  | { kind: "callValue"; callee: Expr; receiver?: Expr; args: Expr[]; untyped?: true }
  | { kind: "newValue"; callee: Expr; args: Expr[] };

type Stmt =
  | { kind: "exprStmt"; expr: Expr }
  | { kind: "ret"; value: Expr | null };

function checkExpr(e: Expr): string {
  switch (e.kind) {
    case "lit":
      return `lit:${e.value}`;
    case "callValue":
      return `call:${checkExpr(e.callee)}:${e.receiver === undefined ? "none" : checkExpr(e.receiver)}:${e.args.length}`;
    case "newValue":
      return `new:${checkExpr(e.callee)}:${e.args.length}`;
  }
}

// Array.map producing a callValue literal whose inferred shape matches newValue
// (tag >= 0) and one whose callee is narrowed to lit (tag < 0).
function makeExact(reads: Expr[], callee: Expr): Stmt[] {
  const body: Stmt[] = reads.map((read) => ({
    kind: "exprStmt",
    expr: { kind: "callValue", callee, args: [read] },
  }));
  body.push({ kind: "ret", value: null });
  return body;
}

function makeNarrow(reads: Expr[]): Stmt[] {
  const callee: Expr = { kind: "lit", value: 1 };
  const body: Stmt[] = reads.map((read) => ({
    kind: "exprStmt",
    expr: { kind: "callValue", callee, args: [read] },
  }));
  body.push({ kind: "ret", value: null });
  return body;
}

const lit1: Expr = { kind: "lit", value: 1 };
const lit2: Expr = { kind: "lit", value: 2 };

for (const s of makeExact([lit2], lit1)) {
  if (s.kind === "exprStmt") console.log("exact:", checkExpr(s.expr));
}
for (const s of makeNarrow([lit2])) {
  if (s.kind === "exprStmt") console.log("narrow:", checkExpr(s.expr));
}

// Direct variable whose shape matches newValue while kind is "callValue".
const directVar = { kind: "callValue" as const, callee: lit1, args: [lit2] };
const directExpr: Expr = directVar;
console.log("direct:", checkExpr(directExpr));

// Sequence expression yielding a recordLit with a literal discriminant different from tag.
let side = 0;
const commaExpr: Expr = (side++, { kind: "callValue" as const, callee: lit1, args: [lit2] });
console.log("comma:", checkExpr(commaExpr), side);

// Widened field type in a sibling discriminated arm.
type Widened = { kind: "a"; x: number } | { kind: "b"; x: number | string };
function checkWidened(w: Widened): string {
  switch (w.kind) {
    case "a":
      return `a:${w.x}`;
    case "b":
      return `b:${typeof w.x}:${w.x}`;
  }
}
const wb = { kind: "b" as const, x: 42 };
const w1: Widened = wb;
console.log("widened:", checkWidened(w1));

// Optional field omitted by a narrower sibling arm.
type Opt = { kind: "a"; x: number; opt?: string } | { kind: "b"; x: number };
function checkOpt(o: Opt): string {
  switch (o.kind) {
    case "a":
      return `a:${o.x}:${o.opt ?? "none"}`;
    case "b":
      return `b:${o.x}`;
  }
}
function mkOpt(isA: boolean): Opt {
  const v: { kind: "a" | "b"; x: number; opt?: string } = isA
    ? { kind: "a", x: 1, opt: "hi" }
    : { kind: "b", x: 2 };
  return v as Opt;
}
console.log("opt:", checkOpt(mkOpt(true)), checkOpt(mkOpt(false)));

// Discriminated source union with newValue-shaped arm into Expr | undefined.
function mkMaybe(flag: boolean, callee: Expr, arg: Expr): Expr | undefined {
  const rec = flag ? { kind: "callValue" as const, callee, args: [arg] } : undefined;
  return rec;
}
const maybe = mkMaybe(true, lit1, lit2);
console.log("retag:", maybe ? checkExpr(maybe) : "undef");

// Narrowed parameter whose checker discriminant matches its own arm keeps identity.
const seen = new Map<Expr, string>();
function checkIdentity(nv: Expr & { kind: "newValue" }, cv: Expr & { kind: "callValue" }): void {
  seen.set(nv, "nv");
  seen.set(cv, "cv");
  console.log("identity:", seen.get(nv), seen.get(cv));
}
const nvNode: Expr & { kind: "newValue" } = { kind: "newValue", callee: lit1, args: [lit2] };
const cvNode: Expr & { kind: "callValue" } = { kind: "callValue", callee: lit1, args: [lit2] };
checkIdentity(nvNode, cvNode);

// Object.values wrapping a newValue-shaped record holding kind: "callValue".
const recordBag = {
  a: { kind: "callValue" as const, callee: lit1, args: [lit2] },
  b: { kind: "lit" as const, value: 9 },
};
const bagValues: Expr[] = Object.values(recordBag);
console.log("values:", bagValues.map(checkExpr).join(","));
