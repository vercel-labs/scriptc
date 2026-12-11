import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../../index.js";
import { FunctionTexts } from "./function-texts.js";
import {
  foldSymbolIdenticalBodies,
  foldSymbolIdenticalBodyParts,
  renameSymbols,
} from "./symbol-fold.js";

/** The whole `.ll` text a source compiles to. */
async function llvmFor(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-symbol-fold-"));
  try {
    for (const [name, source] of Object.entries(files)) await writeFile(join(dir, name), source);
    const result = await compile(join(dir, "main.ts"), {
      outDir: dir,
      outPath: join(dir, "main.ll"),
      outputKind: "llvm",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return await readFile(join(dir, "main.ll"), "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const LIB = `interface Part<P> { props: P; state: { count: number }; draw: () => number }
interface Def<P> { state: (props: P) => { count: number }; draw: (part: Part<P>) => number }
export function define<P extends { label: string }>(def: Def<P>) {
  function Root(props: P) {
    const state = def.state(props)
    const part: Part<P> = { props, state, draw: () => 0 }
    part.draw = () => def.draw(part)
    let total = 0
    total = (total * 3 + part.state.count + part.props.label.length + 0) % 1000003
    total = (total * 5 + part.state.count + part.props.label.length + 3) % 1000003
    total = (total * 7 + part.state.count + part.props.label.length + 6) % 1000003
    return total + part.draw()
  }
  return { Root }
}
`;

function single(props: string, second?: string): string {
  return `import { define } from "./lib.ts"
${props}
const first = define<FirstProps>({ state: () => ({ count: 0 }), draw: (part) => part.state.count + part.props.label.length })
console.log(first.Root({ label: "a" })${second ?? ""})
`;
}

/** The `_Root` bodies in a module text: one per instantiation that kept its
 * own. */
function rootBodies(llvm: string): string[] {
  return [...llvm.matchAll(/^define [^\n]*@sc_bf_[A-Za-z0-9_.$]*_Root\(ptr %sc_env/gm)].map(
    (match) => match[0],
  );
}

test("same-offset generic instances emit one body", async () => {
  const llvm = await llvmFor({
    "lib.ts": LIB,
    // `z_extra` sorts after `label`, so both types place `label` at offset 8.
    "main.ts": single(
      "interface FirstProps { label: string }\ninterface SecondProps { label: string; z_extra: number }",
      `, define<SecondProps>({ state: () => ({ count: 1 }), draw: (part) => part.state.count * 2 + part.props.label.length + part.props.z_extra }).Root({ label: "b", z_extra: 2 })`,
    ),
  });
  expect(rootBodies(llvm)).toHaveLength(1);
});

test("instances whose field offsets differ keep their own bodies", async () => {
  const llvm = await llvmFor({
    "lib.ts": LIB,
    // `extra` sorts before `label`, moving `label` from offset 8 to 16.
    "main.ts": single(
      "interface FirstProps { label: string }\ninterface SecondProps { label: string; extra: number }",
      `, define<SecondProps>({ state: () => ({ count: 1 }), draw: (part) => part.state.count * 2 + part.props.label.length + part.props.extra }).Root({ label: "b", extra: 2 })`,
    ),
  });
  expect(rootBodies(llvm)).toHaveLength(2);
});

test("a body is merged with the definition it names and the references follow", () => {
  const source = `%A = type { i64, ptr }
%B = type { i64, ptr }
@k1 = internal constant i32 1
@k2 = internal constant i32 1
define internal i32 @sc_bf__x25_fn_a(ptr %p) {
entry:
  %v = getelementptr inbounds %A, ptr %p, i64 0, i32 1
  %r = call i32 @sc_f__x25_fn_b(ptr %v)
  ret i32 %r
}
define internal i32 @sc_f__x25_fn_b(ptr %q) {
entry:
  %k = load i32, ptr @k1
  ret i32 %k
}
define internal i32 @sc_bf__x25_fn_c(ptr %p) {
entry:
  %v = getelementptr inbounds %B, ptr %p, i64 0, i32 1
  %r = call i32 @sc_f__x25_fn_d(ptr %v)
  ret i32 %r
}
define internal i32 @sc_f__x25_fn_d(ptr %q) {
entry:
  %k = load i32, ptr @k2
  ret i32 %k
}
`;
  const folded = foldSymbolIdenticalBodies(source);
  expect(folded).not.toContain("@sc_bf__x25_fn_c(");
  expect(folded).not.toContain("@sc_f__x25_fn_d(");
  expect(folded).not.toContain("@k2");
  expect(folded).not.toContain("%B");
  expect(folded.match(/define internal i32 @sc_bf__x25_fn_a/g)).toHaveLength(1);
  expect(folded).toContain("call i32 @sc_f__x25_fn_b(ptr %v)");
});

test("bodies with different immediate operands stay apart", () => {
  const source = `define internal double @sc_bf__x25_fn_a(ptr %p) {
entry:
  %v = load double, ptr %p
  ret double %v
}
define internal double @sc_bf__x25_fn_b(ptr %p) {
entry:
  %v = load double, ptr %p
  ret double 0x3FF0000000000000
}
`;
  expect(foldSymbolIdenticalBodies(source)).toBe(source);
});

test("a referenced constant that differs keeps the bodies apart", () => {
  const source = `@s1 = internal constant [2 x i8] c"ab"
@s2 = internal constant [2 x i8] c"cd"
define internal ptr @sc_bf__x25_fn_a() {
entry:
  ret ptr @s1
}
define internal ptr @sc_bf__x25_fn_b() {
entry:
  ret ptr @s2
}
`;
  expect(foldSymbolIdenticalBodies(source)).toBe(source);
});

test("externally visible and mutable definitions are never merged", () => {
  const source = `@m1 = internal global i32 0
@m2 = internal global i32 0
define i32 @exported(ptr %p) {
entry:
  %v = load i32, ptr %p
  ret i32 %v
}
define internal i32 @sc_bf__x25_fn_i(ptr %p) {
entry:
  %v = load i32, ptr %p
  ret i32 %v
}
define internal i32 @sc_bf__x25_fn_m(ptr %p) {
entry:
  %v = load i32, ptr @m1
  ret i32 %v
}
define internal i32 @sc_bf__x25_fn_n(ptr %p) {
entry:
  %v = load i32, ptr @m2
  ret i32 %v
}
`;
  const folded = foldSymbolIdenticalBodies(source);
  expect(folded).toBe(source);
});

test("start-up sectioned bodies stay specialized", () => {
  const source = `define internal i32 @sc_bf__x25_fn_a(ptr %p) section "sc_startup" {
entry:
  ret i32 1
}
define internal i32 @sc_bf__x25_fn_b(ptr %p) section "sc_startup" {
entry:
  ret i32 1
}
`;
  expect(foldSymbolIdenticalBodies(source)).toBe(source);
});

test("a struct that extends another's layout shares its body, and one that reorders does not", () => {
  const source = `%Short = type { i64, ptr }
%Long = type { i64, ptr, double }
%Other = type { i64, double, ptr }
define internal ptr @sc_bf__x25_fn_a(ptr %p) {
entry:
  %v = getelementptr inbounds %Short, ptr %p, i64 0, i32 1
  ret ptr %v
}
define internal ptr @sc_bf__x25_fn_b(ptr %p) {
entry:
  %v = getelementptr inbounds %Long, ptr %p, i64 0, i32 1
  ret ptr %v
}
define internal ptr @sc_bf__x25_fn_c(ptr %p) {
entry:
  %v = getelementptr inbounds %Other, ptr %p, i64 0, i32 1
  ret ptr %v
}
`;
  const folded = foldSymbolIdenticalBodies(source);
  expect(folded).toContain("@sc_bf__x25_fn_a(");
  expect(folded).not.toContain("@sc_bf__x25_fn_b(");
  expect(folded).toContain("@sc_bf__x25_fn_c(");
});

test("a struct embedded by value keeps its own body when the layouts differ", () => {
  const source = `%InnerA = type { i64, ptr }
%InnerB = type { i64, ptr, double }
%OuterA = type { %InnerA, ptr }
%OuterB = type { %InnerB, ptr }
define internal ptr @sc_bf__x25_fn_a(ptr %p) {
entry:
  %v = getelementptr inbounds %OuterA, ptr %p, i64 0, i32 1
  ret ptr %v
}
define internal ptr @sc_bf__x25_fn_b(ptr %p) {
entry:
  %v = getelementptr inbounds %OuterB, ptr %p, i64 0, i32 1
  ret ptr %v
}
`;
  expect(foldSymbolIdenticalBodies(source)).toBe(source);
});

test("a shorter struct never renames a body that indexes a field it lacks", () => {
  const source = `%Aa = type { i64, ptr }
%Ba = type { i64, ptr, double }
%Ca = type { i64, ptr, double }
define internal ptr @sc_bf__x25_fn_a(ptr %p) {
entry:
  %v = getelementptr inbounds %Ba, ptr %p, i64 0, i32 2
  ret ptr %v
}
define internal ptr @sc_bf__x25_fn_b(ptr %p) {
entry:
  %v = getelementptr inbounds %Ca, ptr %p, i64 0, i32 2
  ret ptr %v
}
define internal ptr @sc_bf__x25_fn_c(ptr %p) {
entry:
  %v = getelementptr inbounds %Aa, ptr %p, i64 0, i32 1
  ret ptr %v
}
define internal ptr @sc_bf__x25_fn_d(ptr %p) {
entry:
  %v = getelementptr inbounds %Ba, ptr %p, i64 0, i32 1
  ret ptr %v
}
`;
  // Without the interchangeable-type rule the shortest name, %Aa, would take
  // the type class and the kept index-2 body would name a two-field struct.
  const folded = foldSymbolIdenticalBodies(source);
  expect(folded).not.toContain("%Aa, ptr %p, i64 0, i32 2");
  expect(folded).toContain("%Ba, ptr %p, i64 0, i32 2");
  expect(folded).toContain("%Aa = type");
});

test("a type used for its size is never replaced by a shorter prefix struct", () => {
  const source = `%Aa = type { i64, ptr, ptr }
%Ba = type { i64, ptr, ptr, { i32, i64 } }
define internal ptr @sc_rnew_rA() {
entry:
  %n = add i64 ptrtoint (ptr getelementptr (%Aa, ptr null, i32 1) to i64), 0
  %p = call ptr @scr_rt_alloc(i64 %n)
  ret ptr %p
}
define internal ptr @sc_rnew_rB() {
entry:
  %n = add i64 ptrtoint (ptr getelementptr (%Ba, ptr null, i32 1) to i64), 0
  %p = call ptr @scr_rt_alloc(i64 %n)
  ret ptr %p
}
declare ptr @scr_rt_alloc(i64)
`;
  expect(foldSymbolIdenticalBodies(source)).toBe(source);
});

test("a type a body allocates by value is never replaced by a shorter prefix struct", () => {
  const source = `%Aa = type { i64, ptr }
%Ba = type { i64, ptr, double }
define internal ptr @sc_bf__x25_fn_a() {
entry:
  %s = alloca %Aa, align 8
  ret ptr %s
}
define internal ptr @sc_bf__x25_fn_b() {
entry:
  %s = alloca %Ba, align 8
  ret ptr %s
}
`;
  expect(foldSymbolIdenticalBodies(source)).toBe(source);
});

test("closure entries whose program-visible names differ never share a body", () => {
  const source = `define internal i32 @sc_f__x25_fn_a(ptr %env) {
entry:
  %r = call i32 @sc_bf__x25_fn_a(ptr %env)
  ret i32 %r
}
define internal i32 @sc_f__x25_fn_b(ptr %env) {
entry:
  %r = call i32 @sc_bf__x25_fn_b(ptr %env)
  ret i32 %r
}
define internal i32 @sc_bf__x25_fn_a(ptr %env) {
entry:
  ret i32 1
}
define internal i32 @sc_bf__x25_fn_b(ptr %env) {
entry:
  ret i32 1
}
`;
  const identity = new Map([
    ["@sc_f__x25_fn_a", '[["alphaNamed"],[]]'],
    ["@sc_f__x25_fn_b", '[["betaNamed"],[]]'],
  ]);
  const folded = foldSymbolIdenticalBodies(source, false, identity);
  expect(folded).toContain("@sc_f__x25_fn_a(");
  expect(folded).toContain("@sc_f__x25_fn_b(");
  // With no differing identity the two wrappers are one.
  const plain = foldSymbolIdenticalBodies(source);
  expect([...plain.matchAll(/^define [^\n]*@sc_f__x25_fn_[ab]\(/gm)]).toHaveLength(1);
});

test("cycle-collector descriptors that differ only in their statistics kind are shared", () => {
  const source = `@sc_rtrace_rA.cyctype = internal global { ptr, ptr, i32, i32 } { ptr @sc_rtrace_rA, ptr @sc_rgcfree_rA, i32 4, i32 0 }
@sc_rtrace_rB.cyctype = internal global { ptr, ptr, i32, i32 } { ptr @sc_rtrace_rB, ptr @sc_rgcfree_rB, i32 9, i32 0 }
define internal void @sc_rtrace_rA(ptr %o, ptr %visit, ptr %ctx) {
entry:
  ret void
}
define internal void @sc_rtrace_rB(ptr %o, ptr %visit, ptr %ctx) {
entry:
  ret void
}
define internal void @sc_rgcfree_rA(ptr %o) {
entry:
  ret void
}
define internal void @sc_rgcfree_rB(ptr %o) {
entry:
  ret void
}
define internal ptr @sc_rnew_rA() {
entry:
  %p = call ptr @scr_cyc_alloc(i64 32, ptr @sc_rtrace_rA.cyctype)
  ret ptr %p
}
define internal ptr @sc_rnew_rB() {
entry:
  %p = call ptr @scr_cyc_alloc(i64 32, ptr @sc_rtrace_rB.cyctype)
  ret ptr %p
}
declare ptr @scr_cyc_alloc(i64, ptr)
`;
  const folded = foldSymbolIdenticalBodies(source);
  expect(folded).toContain("@sc_rtrace_rA.cyctype");
  expect(folded).not.toContain("@sc_rtrace_rB.cyctype");
});

test("string literals holding symbol-like bytes are not rewritten", () => {
  const renamed = renameSymbols(
    '  %a = load ptr, ptr @old\n  %b = call i32 @f(c"@old")\n',
    new Map([["@old", "@new"]]),
  );
  expect(renamed).toContain("ptr @new");
  expect(renamed).toContain('c"@old"');
});

test("an entry the program compares by address never folds", () => {
  const source = `define internal i32 @sc_f__x25_fn_a(ptr %env) {
entry:
  %r = call i32 @sc_bf__x25_fn_a(ptr %env)
  ret i32 %r
}
define internal i32 @sc_f__x25_fn_b(ptr %env) {
entry:
  %r = call i32 @sc_bf__x25_fn_b(ptr %env)
  ret i32 %r
}
define internal i32 @sc_bf__x25_fn_a(ptr %env) {
entry:
  ret i32 1
}
define internal i32 @sc_bf__x25_fn_b(ptr %env) {
entry:
  ret i32 1
}
`;
  // `viewOf` compares a closure's code against the adapter body, so the body
  // is the symbol's identity: folding it would make two views compare equal.
  const observed = new Set(["@sc_bf__x25_fn_a"]);
  const guarded = foldSymbolIdenticalBodies(source, false, undefined, observed);
  expect([...guarded.matchAll(/^define [^\n]*@sc_bf__x25_fn_[ab]\(/gm)]).toHaveLength(2);
  // Nothing observes the addresses: the two bodies are one.
  const plain = foldSymbolIdenticalBodies(source);
  expect([...plain.matchAll(/^define [^\n]*@sc_bf__x25_fn_[ab]\(/gm)]).toHaveLength(1);
});

test("weak-only descriptors with different weak traces never share one", () => {
  const trace = (
    index: number,
  ): string => `%p = getelementptr inbounds %S, ptr %o, i64 0, i32 ${index}
  call void %visit(ptr %p, ptr %ctx)
  ret void`;
  const source = (visit: number): string => `%S = type { i64, ptr, ptr }
@sc_rtrace_rA.cyctype = internal global { ptr, ptr, i32, i32 } { ptr @scr_cyc_no_children, ptr @sc_rgcfree, i32 4, i32 0 }
@sc_rtrace_rB.cyctype = internal global { ptr, ptr, i32, i32 } { ptr @scr_cyc_no_children, ptr @sc_rgcfree, i32 9, i32 0 }
define internal void @sc_rgcfree(ptr %o) {
entry:
  ret void
}
define internal void @sc_rtrace_rA(ptr %o, ptr %visit, ptr %ctx) {
entry:
  ${trace(1)}
}
define internal void @sc_rtrace_rB(ptr %o, ptr %visit, ptr %ctx) {
entry:
  ${trace(visit)}
}
define internal ptr @sc_rnew_rA() {
entry:
  %p = call ptr @scr_cyc_alloc(i64 24, ptr @sc_rtrace_rA.cyctype)
  ret ptr %p
}
define internal ptr @sc_rnew_rB() {
entry:
  %p = call ptr @scr_cyc_alloc(i64 24, ptr @sc_rtrace_rB.cyctype)
  ret ptr %p
}
declare ptr @scr_cyc_alloc(i64, ptr)
declare void @scr_cyc_no_children(ptr, ptr, ptr)
`;
  const traces = new Map([
    ["@sc_rtrace_rA.cyctype", "@sc_rtrace_rA"],
    ["@sc_rtrace_rB.cyctype", "@sc_rtrace_rB"],
  ]);
  // The descriptors differ only in their statistics kind, but their weak
  // traces visit different offsets: one registry id would run one layout's
  // trace over the other, so neither the descriptors nor the rnews fold.
  const differing = foldSymbolIdenticalBodies(source(2), false, undefined, undefined, traces);
  expect(differing).toContain("@sc_rtrace_rA.cyctype");
  expect(differing).toContain("@sc_rtrace_rB.cyctype");
  expect(differing).toContain("@sc_rnew_rB(");
  // Bisimilar weak traces may share one descriptor and one rnew.
  const equal = foldSymbolIdenticalBodies(source(1), false, undefined, undefined, traces);
  expect(equal).toContain("@sc_rtrace_rA.cyctype");
  expect(equal).not.toContain("@sc_rtrace_rB.cyctype");
  expect(equal).not.toContain("@sc_rnew_rB(");
});

test("folding spilled parts releases their temporary file", () => {
  const texts = new FunctionTexts();
  try {
    const part = texts.add(`define internal i32 @sc_bf__x25_fn_a(ptr %p) {
entry:
  ret i32 1
}
define internal i32 @sc_bf__x25_fn_b(ptr %p) {
entry:
  ret i32 1
}
`);
    const dir = dirname(part.file);
    const out = foldSymbolIdenticalBodyParts([part]);
    expect(typeof out[0]).toBe("string");
    expect(existsSync(dir)).toBe(false);
  } finally {
    texts.dispose();
  }
});

test("a folded type keeps the declaration that comes first in the module", () => {
  // The lexicographically smaller name is declared after a use of the other;
  // LLVM requires a named type to be defined before its first use, so the
  // class must keep the earlier declaration, not the smaller name.
  const source = `%ZT = type { i64, ptr }
define internal ptr @sc_bf__x25_fn_a(ptr %p) {
entry:
  %v = getelementptr inbounds %ZT, ptr %p, i64 0, i32 1
  ret ptr %v
}
%AT = type { i64, ptr }
define internal ptr @sc_bf__x25_fn_b(ptr %p) {
entry:
  %v = getelementptr inbounds %AT, ptr %p, i64 0, i32 1
  ret ptr %v
}
`;
  const folded = foldSymbolIdenticalBodies(source);
  expect(folded).not.toContain("%AT");
  expect(folded.indexOf("%ZT = type")).toBeLessThan(folded.indexOf("%ZT, ptr %p"));
  expect([...folded.matchAll(/^define [^\n]*@sc_bf__x25_fn_[ab]\(/gm)]).toHaveLength(1);
});

test("debug builds are left as emitted", () => {
  const source = `define internal i32 @sc_bf__x25_fn_a(ptr %p) {
entry:
  ret i32 1
}
define internal i32 @sc_bf__x25_fn_b(ptr %p) {
entry:
  ret i32 1
}
`;
  expect(foldSymbolIdenticalBodies(source, true)).toBe(source);
});
