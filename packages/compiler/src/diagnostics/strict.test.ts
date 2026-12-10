import { expect, test } from "vitest";
import type { DiagnosticCode } from "./codes.js";
import type { ScrDiagnostic } from "./diagnostic.js";
import { allowedCodesAt, isStrictCode, strictErrors } from "./strict.js";

const loc = { file: "main.ts", start: 0, end: 1 };
const diag = (code: string, start = 0, severity?: "error" | "warning"): ScrDiagnostic => ({
  code: code as DiagnosticCode,
  message: code,
  loc: { ...loc, start },
  ...(severity === undefined ? {} : { severity }),
});

test("strict promotes the performance and copy findings, not key order", () => {
  expect(isStrictCode("SC6001")).toBe(true);
  expect(isStrictCode("SC6007")).toBe(true);
  expect(isStrictCode("SC6101")).toBe(true);
  expect(isStrictCode("SC6104")).toBe(true);
  expect(isStrictCode("SC6107")).toBe(true);
  expect(isStrictCode("SC6014")).toBe(false);
  expect(isStrictCode("SC8004")).toBe(false);
});

test("an allow comment names the codes on its line", () => {
  const text = [
    "const payload = JSON.parse(text); // scriptc-allow SC6101",
    "const copy = value; // scriptc-allow SC6001, SC6014",
    "const other = value; // just a comment",
    'const text2 = "// scriptc-allow SC6001";',
    "const plain = value;",
  ].join("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const at = (line: number): number => starts[line - 1]!;
  expect([...allowedCodesAt(text, at(1))]).toEqual(["SC6101"]);
  expect([...allowedCodesAt(text, at(2))]).toEqual(["SC6001", "SC6014"]);
  expect([...allowedCodesAt(text, at(3))]).toEqual([]);
  // A string that spells the comment is not a comment.
  expect([...allowedCodesAt(text, at(4))]).toEqual([]);
});

test("a block comment does not hide or supply a trailing allow comment", () => {
  // An apostrophe inside a block comment must not swallow the real comment.
  expect([...allowedCodesAt("const x = a; /* don't narrow */ // scriptc-allow SC6101", 0)]).toEqual(
    ["SC6101"],
  );
  // An allow comment inside a block comment exempts nothing.
  expect([...allowedCodesAt("/* see // scriptc-allow SC6101 */ const x = a;", 0)]).toEqual([]);
  // A block comment that stays open hides the rest of the line.
  expect([...allowedCodesAt("const x = a; /* // scriptc-allow SC6101", 0)]).toEqual([]);
  // A string that opens a block comment is still just a string.
  expect([...allowedCodesAt('const s = "/*"; const y = a; // scriptc-allow SC6001', 0)]).toEqual([
    "SC6001",
  ]);
});

test("a regex literal does not hide a trailing allow comment", () => {
  // The `/*` in the character class is part of the pattern, not a comment.
  expect([
    ...allowedCodesAt("const rx = /[/*]/; annotate(wide); // scriptc-allow SC6001", 0),
  ]).toEqual(["SC6001"]);
  // A line that starts with a regular expression is still code.
  expect([...allowedCodesAt("/[/*]/.test(text); // scriptc-allow SC6101", 0)]).toEqual(["SC6101"]);
  // A division is not a regular expression, so the comment after it counts.
  expect([...allowedCodesAt("const share = total / count; // scriptc-allow SC6001", 0)]).toEqual([
    "SC6001",
  ]);
  // A directive spelled inside a regular expression grants nothing.
  expect([...allowedCodesAt("const rx = /\\/\\/ scriptc-allow SC6001/; const y = a;", 0)]).toEqual(
    [],
  );
});

test("a block comment that started on an earlier line ends where it closes", () => {
  const text = [
    "const x = a; /* open",
    "still inside // scriptc-allow SC6101 */ // scriptc-allow SC6001",
  ].join("\n");
  expect([...allowedCodesAt(text, 0)]).toEqual([]);
  expect([...allowedCodesAt(text, text.indexOf("still inside"))]).toEqual(["SC6001"]);
});

test("a regex literal after a closing parenthesis does not hide the allow comment", () => {
  // After the `)` of an `if`, a slash opens a regular expression.
  const text = 'if (wide.a > 0) /[/*]/.test("x"); annotate(wide); // scriptc-allow SC6001';
  expect([...allowedCodesAt(text, 0)]).toEqual(["SC6001"]);
});

test("a division continued from the previous line is not a regex literal", () => {
  const text = ["const n = 12", "  / 2; annotate(wide); /* note */ // scriptc-allow SC6001"].join(
    "\n",
  );
  expect([...allowedCodesAt(text, text.indexOf("annotate"))]).toEqual(["SC6001"]);
  expect([...allowedCodesAt(text, 0)]).toEqual([]);
});

test.each([
  ["LF", "\n"],
  ["CRLF", "\r\n"],
])("an allow comment after a %s line continuation waives only its own line", (_name, eol) => {
  for (const [open, close] of [
    ['"', '"'],
    ["`", "`"],
    ["`${1}", "`"],
  ] as const) {
    const text = `annotate(wide); const s = ${open}x\\${eol}y${close}; // scriptc-allow SC6001${eol}`;
    expect([...allowedCodesAt(text, 0)]).toEqual([]);
    expect([...allowedCodesAt(text, text.indexOf("y"))]).toEqual(["SC6001"]);
    const errors = strictErrors([diag("SC6001", 0)], new Map([["main.ts", text]]));
    expect(errors.map((d) => d.code)).toEqual(["SC6001"]);
  }
});

test("a template that spans lines leaves each directive on its own line", () => {
  const text = ["annotate(wide); const s = `x", "// scriptc-allow SC6001", "`; const y = 1;"].join(
    "\n",
  );
  expect([...allowedCodesAt(text, 0)]).toEqual([]);
  expect([...allowedCodesAt(text, text.indexOf("//"))]).toEqual([]);
});

test("JSX text that spells a comment is not one", () => {
  const text = "const el = <p>don't // scriptc-allow SC6001</p>; const y = a;";
  expect([...allowedCodesAt(text, 0, "view.tsx")]).toEqual([]);
  const real = "const el = <p>don't</p>; annotate(wide); // scriptc-allow SC6001";
  expect([...allowedCodesAt(real, 0, "view.tsx")]).toEqual(["SC6001"]);
});

test("strictErrors promotes codes and honors the allow comment", () => {
  const source = "const w: W = x; // scriptc-allow SC6001\nconst n: N = w;";
  const sourceTexts = new Map([["main.ts", source]]);
  const errors = strictErrors(
    [diag("SC6001", 0), diag("SC6001", source.indexOf("const n")), diag("SC6014", 0)],
    sourceTexts,
  );
  expect(errors.map((d) => [d.code, d.severity, d.loc.start])).toEqual([
    ["SC6001", "error", source.indexOf("const n")],
  ]);
});

test("an island error is allowed only on its own import line", () => {
  const islandAt = (text: string): ScrDiagnostic => {
    const start = text.indexOf("import");
    return {
      code: "SC8001",
      severity: "error",
      message: "strict mode does not allow Node islands: copy-kit",
      loc: { file: "main.ts", start, end: start + 1 },
    };
  };
  const importLine = "import { kit } from 'copy-kit';";
  // A comment on the line above does not opt the island out.
  const above = ["// scriptc-allow SC8001", importLine].join("\n");
  expect(strictErrors([islandAt(above)], new Map([["main.ts", above]]))).toHaveLength(1);
  // On the import line it does.
  const onLine = `${importLine} // scriptc-allow SC8001`;
  expect(strictErrors([islandAt(onLine)], new Map([["main.ts", onLine]]))).toEqual([]);
});

test("an SC6107 aggregate asks each function's own line, across files", () => {
  const one = "function one(v: any) { return v.n; }";
  const two = "function two(v: any) { return v.n; } // scriptc-allow SC6107";
  const texts = new Map([
    ["one.ts", one],
    ["two.ts", two],
  ]);
  const aggregate: ScrDiagnostic = {
    code: "SC6107",
    message: "2 functions compile to the dynamic tier",
    loc: { file: "one.ts", start: 0, end: 1 },
    dynamicTier: {
      entries: [
        {
          name: "one",
          where: "one.ts:1",
          loc: { file: "one.ts", start: 0, end: 1 },
          cause: null,
          hot: null,
        },
        {
          name: "two",
          where: "two.ts:1",
          loc: { file: "two.ts", start: 0, end: 1 },
          cause: null,
          hot: null,
        },
      ],
      packages: [],
    },
  };
  const errors = strictErrors([aggregate], texts);
  expect(errors).toHaveLength(1);
  expect(errors[0]?.code).toBe("SC6107");
  expect(errors[0]?.message).toContain("  one (");
  expect(errors[0]?.message).not.toContain("  two (");
});

test("an SC6107 aggregate still fails on npm package code no line can allow", () => {
  const text = "function one(v: any) { return v.n; } // scriptc-allow SC6107";
  const aggregate: ScrDiagnostic = {
    code: "SC6107",
    message: "1 function compiles to the dynamic tier",
    loc: { file: "one.ts", start: 0, end: 1 },
    dynamicTier: {
      entries: [
        {
          name: "one",
          where: "one.ts:1",
          loc: { file: "one.ts", start: 0, end: 1 },
          cause: null,
          hot: null,
        },
      ],
      packages: [{ name: "untyped-kit", functions: 1 }],
    },
  };
  const errors = strictErrors([aggregate], new Map([["one.ts", text]]));
  expect(errors).toHaveLength(1);
  expect(errors[0]?.message).toContain("untyped-kit");
  expect(errors[0]?.message).not.toContain("  one (");
});

test("a package-only aggregate is not exempted by a fallback line", () => {
  const aggregate: ScrDiagnostic = {
    code: "SC6107",
    message: "untyped code in npm packages compiles to the dynamic tier",
    loc: { file: "one.ts", start: 0, end: 1 },
    dynamicTier: { entries: [], packages: [{ name: "untyped-kit", functions: 1 }] },
  };
  const errors = strictErrors([aggregate], new Map([["one.ts", "// scriptc-allow SC6107\n"]]));
  expect(errors).toHaveLength(1);
  expect(errors[0]?.code).toBe("SC6107");
});

test("deeply nested expressions do not overflow the stack when scanning allow comments", () => {
  const sum = Array.from({ length: 8_000 }, () => "1").join(" + ");
  const text = `const total = ${sum};\nconst other = x; // scriptc-allow SC6001`;
  const otherAt = text.indexOf("const other");
  expect([...allowedCodesAt(text, otherAt)]).toEqual(["SC6001"]);
  const errors = strictErrors(
    [diag("SC6001", 0), diag("SC6001", otherAt)],
    new Map([["main.ts", text]]),
  );
  expect(errors.map((d) => d.loc.start)).toEqual([0]);
});
