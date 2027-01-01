/* Monomorphized instances lift one copy of a generic's body per instantiation.
 * When two instances' bodies are equal up to the names of record types with
 * identical layouts (and the RC helpers they use), the second copy is folded
 * into a thin wrapper of the first. The folded function keeps its own symbol,
 * attributes and address, so function identity stays per instance; only the
 * body moves. The canonical body must stay a single copy, so its alwaysinline
 * attribute is dropped while the wrapper keeps its own. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModuleSource } from "../src/backend/llvm/emitter.js";
import { canonicalizeShapeText, foldIdenticalBodies } from "../src/backend/llvm/function-dedupe.js";
import { textOfPart } from "../src/text-parts.js";

/** One generic component whose `draw` closure is lifted once per call to
 * `define`; structurally identical State/Api/Props triples give the lifted
 * bodies the same machine code over differently named record types. */
function program(instances: number): string {
  const fields = [
    ["count", "name"],
    ["open", "title"],
    ["depth", "key"],
  ];
  let source = `interface Props { id?: string; label?: string }
interface Box<State, Api, P extends Props> { draw: (props: P, state: State, api: Api) => number }
function define<State, Api, P extends Props>(input: {
  state: () => State
  api: (state: State) => Api
  draw: (props: P, state: State, api: Api) => number
}): Box<State, Api, P> {
  return {
    draw: (props, state, api) => {
      let total = props.id ? props.id.length : 0
      for (let round = 0; round < 4; round++) {
        total += input.draw(props, state, api)
        if (props.label) total += props.label.length
      }
      return total
    },
  }
}
`;
  for (let i = 0; i < instances; i++) {
    const [first, second] = fields[i % fields.length]!;
    source += `const state${i} = { ${first}: 1, ${second}: "x" }
const api${i} = { bump: () => { state${i}.${first} += 1 } }
const box${i} = define({
  state: () => state${i},
  api: () => api${i},
  draw: (props, state, api) => { api.bump(); return state.${first} + (props.id?.length ?? 0) },
})
console.log(box${i}.draw({ id: "a", label: "b" }, state${i}, api${i}))
`;
  }
  return source;
}

async function emit(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dedupe-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outPath, outDir: dir, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    // The production text path: real builds fold equal bodies.
    const emitted = emitLlvmModuleSource(deserializeModule(await readFile(outPath, "utf8")), {
      pointerBits: 64,
    });
    if (typeof emitted === "string") return emitted;
    return emitted.map((part) => (typeof part === "string" ? part : textOfPart(part))).join("\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface Fn {
  header: string;
  symbol: string;
  body: string;
}

/** The module's define texts, each with its header, symbol and body. */
function functions(ll: string): Fn[] {
  const out: Fn[] = [];
  const starts = [...ll.matchAll(/^define internal /gm)].map((m) => m.index!);
  for (let i = 0; i < starts.length; i++) {
    const text = ll.slice(starts[i]!, starts[i + 1] ?? ll.length);
    const nl = text.indexOf("\n");
    const header = text.slice(0, nl);
    const at = header.indexOf(" @");
    const open = header.indexOf("(", at);
    out.push({
      header,
      symbol: header.slice(at + 2, open),
      body: text.slice(nl + 1),
    });
  }
  return out;
}

test("equal monomorphized bodies become wrappers of one canonical body", async () => {
  const ll = await emit(program(2));
  const fns = functions(ll);
  const wrappers = fns.filter((fn) => fn.body.includes("%dedupe = call"));
  expect(wrappers.length).toBeGreaterThan(0);
  let lifted = 0;
  for (const wrapper of wrappers) {
    const target = /call [^@]*@(sc_[.$A-Za-z0-9_-]+)\(/.exec(wrapper.body)![1]!;
    const canonical = fns.find((fn) => fn.symbol === target);
    expect(canonical).toBeDefined();
    // The canonical body must stay one copy; an alwaysinline header would
    // let the inliner put it back into every wrapper.
    expect(canonical!.header).not.toMatch(/alwaysinline/);
    if (wrapper.header.includes("alwaysinline")) lifted++;
    // Identity: the folded instance keeps its own definition and symbol.
    expect(wrapper.symbol).not.toBe(target);
  }
  // The lifted closure body was alwaysinline at emission; its wrapper keeps
  // that attribute so call sites still inline the call, and its canonical was
  // unpinned so the body is not inlined back.
  expect(lifted).toBeGreaterThan(0);
});

test("one instance produces no wrappers", async () => {
  const ll = await emit(program(1));
  expect(ll).not.toContain("%dedupe = call");
});

test("structurally identical record layouts keep one type definition", async () => {
  // Two records that differ only in field names lower to the same layout.
  const ll = await emit(`interface A { x: number }
interface B { y: number }
function fa(a: A): number { return a.x }
function fb(b: B): number { return b.y }
console.log(fa({ x: 1 }) + fb({ y: 2 }))
`);
  const definitions = ll
    .split("\n")
    .filter((line) => /^%sc_rs_[.$A-Za-z0-9_-]+ = type /.test(line));
  expect(definitions.length).toBe(1);
  expect(definitions[0]).toMatch(/\{ i64, double \}/);
  // Every reference names the one surviving type.
  const ids = new Set([...ll.matchAll(/%sc_rs_([.$A-Za-z0-9_-]+)/g)].map((m) => m[1]));
  expect(ids.size).toBe(1);
});

test("a folded body keeps the lines that followed its definition", () => {
  const parts = [
    "define internal void @f(ptr %o) alwaysinline #0 {\nentry:\n  ret void\n}\n\n@tail = global i32 7\n",
    "define internal void @g(ptr %o) alwaysinline #0 {\nentry:\n  ret void\n}\n",
  ];
  const out = foldIdenticalBodies(parts).map((part) => textOfPart(part));
  // The canonical is g's target and keeps its body; the tail after it stays.
  expect(out[0]).toContain("define internal void @f(ptr %o) #0");
  expect(out[0]).toContain("  ret void\n}");
  expect(out[0]).toContain("@tail = global i32 7");
  // The duplicate keeps its header and symbol around a call to f.
  expect(out[1]).toContain("define internal void @g(ptr %o) alwaysinline #0");
  expect(out[1]).toContain("call void @f(ptr %o)");
});

test("a wrapper keeps the header's return attributes off the ret", () => {
  const parts = [
    "define internal zeroext i1 @f(ptr %o) alwaysinline #0 {\nentry:\n  ret i1 true\n}\n",
    "define internal zeroext i1 @g(ptr %o) alwaysinline #0 {\nentry:\n  ret i1 true\n}\n",
  ];
  const out = foldIdenticalBodies(parts).map((part) => textOfPart(part));
  expect(out[1]).toContain("%dedupe = call zeroext i1 @f(ptr %o)");
  expect(out[1]).toContain("ret i1 %dedupe");
  expect(out[1]).not.toContain("ret zeroext");
});

test("a string constant full of retain headers costs linear time", () => {
  const header = "define internal ptr @sc_rretain_aaaa0000(ptr %o) { ";
  const text = (count: number): string =>
    `@s = private constant [1 x i8] c"${header.repeat(count)}"\n` +
    "define internal ptr @sc_rretain_real0001(ptr %o) {\nentry:\n  ret ptr %o\n}\n";
  const timed = (count: number): number => {
    const input = text(count);
    const started = performance.now();
    canonicalizeShapeText([input]);
    return performance.now() - started;
  };
  // An unanchored scan brace-matches every header-shaped span in the string
  // against the rest of the text, which is quadratic in the literal's size.
  const small = timed(4000);
  const large = timed(8000);
  expect(small).toBeLessThan(300);
  expect(large).toBeLessThan(3 * small + 100);
});

test("a brace in a name comment does not end a definition", () => {
  const withStore =
    "define internal void @f(ptr %o) alwaysinline #0 { ; f}\nentry:\n  store ptr %o, ptr %o\n  ret void\n}\n";
  const plain = "define internal void @g(ptr %o) alwaysinline #0 { ; g}\nentry:\n  ret void\n}\n";
  // The bodies differ; the brace in each name comment must not truncate them
  // to equal texts.
  const out = foldIdenticalBodies([withStore, plain])
    .map((part) => textOfPart(part))
    .join("");
  expect(out).not.toContain("%dedupe");
});

test("chunks are reassembled into one part per definition", () => {
  const parts = ["%sc_rs_r0 = type { i64 }\n"];
  for (let i = 0; i < 4000; i++)
    parts.push(`define internal void @f${i}(ptr %o) alwaysinline #0 {\nentry:\n  ret void\n}\n`);
  const out = canonicalizeShapeText(parts);
  expect(out.length).toBe(4001);
  expect(textOfPart(out[0]!)).toContain("%sc_rs_r0 = type { i64 }");
  expect(textOfPart(out[4000]!)).toContain("@f3999(");
});

test("a module past the fold's size bound is emitted as it was", () => {
  // A spilled build's part is a range of a temporary file. Folding it would
  // put the text back on the heap, so the fold leaves it alone and never
  // opens the file.
  const part = { file: "/nonexistent/self.ll", offset: 0, length: 300 * 1024 * 1024 };
  const out = foldIdenticalBodies([part]);
  expect(out.length).toBe(1);
  expect(out[0]).toBe(part);
});

test("a name inside a string constant is data, not a reference", () => {
  const parts = [
    "define internal ptr @sc_rretain_a(ptr %o) {\nentry:\n  ret ptr %o\n}\n",
    "define internal ptr @sc_rretain_b(ptr %o) {\nentry:\n  ret ptr %o\n}\n",
    '@data = private constant [14 x i8] c"@sc_rretain_b\\00", align 1\n',
    "%sc_rs_1 = type { i64 }\n",
    "%sc_rs_2 = type { i64 }\n",
    '@types = private constant [9 x i8] c"%sc_rs_2\\00", align 1\n',
  ];
  const out = canonicalizeShapeText(parts)
    .map((part) => textOfPart(part))
    .join("");
  // The duplicate helper and the duplicate layout are gone from the code...
  expect(out).not.toContain("define internal ptr @sc_rretain_b");
  expect(out).not.toContain("%sc_rs_2 = type");
  // ...but the strings still hold exactly the bytes the program wrote.
  expect(out).toContain('c"@sc_rretain_b\\00"');
  expect(out).toContain('c"%sc_rs_2\\00"');
});

test("bodies that differ only inside a string constant do not fold", () => {
  const parts = [
    "define internal void @helper() alwaysinline #0 {\nentry:\n  ret void\n}\n",
    "define internal void @other() alwaysinline #0 {\nentry:\n  ret void\n}\n",
    'define internal void @f() alwaysinline #0 {\nentry:\n  call void asm sideeffect "@helper(", ""()\n  ret void\n}\n',
    'define internal void @g() alwaysinline #0 {\nentry:\n  call void asm sideeffect "@other(", ""()\n  ret void\n}\n',
  ];
  const out = foldIdenticalBodies(parts)
    .map((part) => textOfPart(part))
    .join("");
  // helper and other have equal bodies, but f and g name different symbols
  // inside a string; that text is data, so their bodies differ.
  expect(out).toMatch(/define internal void @f\(\)[^}]*asm sideeffect "@helper\("/);
  expect(out).toMatch(/define internal void @g\(\)[^}]*asm sideeffect "@other\("/);
  expect(out).not.toContain("call void @f()");
});

test("a type name inside a string constant is data, not a reference", () => {
  const parts = [
    "%t1 = type { i64 }\n",
    "%t2 = type { i64 }\n",
    'define internal void @f() alwaysinline #0 {\nentry:\n  call void asm sideeffect "%t1", ""()\n  ret void\n}\n',
    'define internal void @g() alwaysinline #0 {\nentry:\n  call void asm sideeffect "%t2", ""()\n  ret void\n}\n',
  ];
  const out = foldIdenticalBodies(parts)
    .map((part) => textOfPart(part))
    .join("");
  // The two layouts are interchangeable, but the two strings are not.
  expect(out).toMatch(/define internal void @f\(\)[^}]*"%t1"/);
  expect(out).toMatch(/define internal void @g\(\)[^}]*"%t2"/);
  expect(out).not.toContain("call void @f()");
});

test("per-shape RC helper bodies stay as emitted", () => {
  // The emitter's symbol-only fold proves two equal shapes interchangeable
  // from these bodies, and rewrites the environment-value tables naming
  // them; a wrapper would hide that proof and leave a second table.
  const parts = [
    "define internal void @sc_rrelease_rA(ptr %o) alwaysinline #0 {\nentry:\n  call void @sc_rrelease_shared_slow(ptr %o)\n  ret void\n}\n",
    "define internal void @sc_rrelease_rB(ptr %o) alwaysinline #0 {\nentry:\n  call void @sc_rrelease_shared_slow(ptr %o)\n  ret void\n}\n",
  ];
  const out = foldIdenticalBodies(parts)
    .map((part) => textOfPart(part))
    .join("");
  expect(out).not.toContain("%dedupe");
  expect(out.match(/sc_rrelease_r[AB]\(ptr %o\) alwaysinline/g)?.length).toBe(2);
});

test("recursive bodies and bodies that take a function's address do not fold", () => {
  const recursive = [
    "define internal void @a() alwaysinline #0 {\nentry:\n  call void @a()\n  ret void\n}\n",
    "define internal void @b() alwaysinline #0 {\nentry:\n  call void @b()\n  ret void\n}\n",
  ];
  expect(
    foldIdenticalBodies(recursive)
      .map((part) => textOfPart(part))
      .join(""),
  ).not.toContain("%dedupe");
  const values = [
    "define internal void @h1() alwaysinline #0 {\nentry:\n  ret void\n}\n",
    "define internal void @h2() alwaysinline #0 {\nentry:\n  ret void\n}\n",
    "define internal void @a(ptr %o) alwaysinline #0 {\nentry:\n  store ptr @h1, ptr %o\n  ret void\n}\n",
    "define internal void @b(ptr %o) alwaysinline #0 {\nentry:\n  store ptr @h2, ptr %o\n  ret void\n}\n",
  ];
  const text = foldIdenticalBodies(values)
    .map((part) => textOfPart(part))
    .join("");
  // h1 and h2 fold (their bodies are equal); a and b must not, because each
  // stores a different function's address and the wrapper would change it.
  expect(text).toMatch(/define internal void @a\(ptr %o\)[^}]*store ptr @h1/);
  expect(text).toMatch(/define internal void @b\(ptr %o\)[^}]*store ptr @h2/);
});

test("functions that call each other do not stop other equal bodies from folding", () => {
  const parts = [
    "define internal void @ping() alwaysinline #0 {\nentry:\n  call void @pong()\n  ret void\n}\n",
    "define internal void @pong() alwaysinline #0 {\nentry:\n  call void @ping()\n  unreachable\n}\n",
    "define internal void @f() alwaysinline #0 {\nentry:\n  call void @ping()\n  ret void\n}\n",
    "define internal void @g() alwaysinline #0 {\nentry:\n  call void @ping()\n  ret void\n}\n",
  ];
  const out = foldIdenticalBodies(parts).map((part) => textOfPart(part));
  expect(out[0]).toContain("call void @pong()");
  expect(out[1]).toContain("call void @ping()");
  expect(out[2]).toContain("call void @ping()");
  expect(out[3]).toContain("call void @f()");
});
