import { expect, test } from "vitest";
import { ffiUnusedBindingDiag, type ScrDiagnostic } from "./diagnostic.js";
import {
  renderDeferredWarnings,
  renderDiagnostic,
  renderDiagnostics,
  renderStartupWarnings,
  renderWarnings,
  WARNINGS_RENDERED,
} from "./render.js";

function diag(file: string, start: number, end: number): ScrDiagnostic {
  return { code: "SC2020", message: "not supported", loc: { file, start, end } };
}

test("a short line renders whole", () => {
  const text = "const a = 1;\nconst b = a.c;\nconst d = 2;";
  const start = text.indexOf("a.c");
  expect(renderDiagnostic(diag("m.ts", start, start + 3), { text })).toBe(
    [
      "m.ts:2:11 - error SC2020: not supported",
      "",
      "  1 | const a = 1;",
      "  2 | const b = a.c;",
      "    |           ^~~",
      "  3 | const d = 2;",
    ].join("\n"),
  );
});

test("an explicit error severity wins over an island note code", () => {
  const text = "import { kit } from 'copy-kit';";
  const start = text.indexOf("copy-kit");
  const loc = { file: "m.ts", start, end: start + 8 };
  const first = (d: ScrDiagnostic): string => renderDiagnostic(d, { text }).split("\n")[0] ?? "";
  expect(
    first({
      code: "SC8001",
      severity: "error",
      message: "strict mode does not allow Node islands: copy-kit",
      loc,
    }),
  ).toContain(" - error SC8001:");
  expect(first({ code: "SC8001", message: "would run in Node", loc })).toContain(" - note SC8001:");
});

test("a long line renders a window around the column", () => {
  const line = "x".repeat(1000) + "bad" + "y".repeat(1000);
  const text = "first\n" + line + "\nlast";
  const start = text.indexOf("bad");
  const out = renderDiagnostic(diag("min.js", start, start + 3), { text });
  const lines = out.split("\n");
  expect(lines[0]).toBe("min.js:2:1001 - error SC2020: not supported");
  // the window starts 120 characters before the column
  expect(lines[3]).toBe(`  2 | …${"x".repeat(120)}bad${"y".repeat(277)}…`);
  expect(lines[4]).toBe(`    | ${" ".repeat(121)}^~~`);
  // context lines share the window: "first" and "last" start before it
  expect(lines[2]).toBe("  1 | …");
  expect(lines[5]).toBe("  3 | …");
});

test("a window at the line's end keeps the last characters", () => {
  const line = "a".repeat(600) + "end";
  const start = line.indexOf("end");
  const out = renderDiagnostic(diag("e.js", start, start + 3), { text: line });
  const lines = out.split("\n");
  expect(lines[2]).toBe(`  1 | …${"a".repeat(397)}end`);
  expect(lines[3]).toBe(`    | ${" ".repeat(398)}^~~`);
});

test("thousands of diagnostics on a minified line render without exhausting string length", () => {
  // one 2 MB line with 20,000 diagnostics: rendering every frame line whole
  // would need tens of gigabytes
  const text = "a;".repeat(1_000_000);
  const diags = Array.from({ length: 20_000 }, (_, i) => diag("bundle.js", i * 100, i * 100 + 1));
  const out = renderDiagnostics(diags, new Map([["bundle.js", text]]));
  expect(out.split(" - error SC2020: ").length - 1).toBe(20_000);
  expect(out.length).toBeLessThan(20_000 * 1_000);
});

test("a build renders a bounded number of warnings and counts the rest by code", () => {
  const text = "const n = w;\n";
  const warning = (code: ScrDiagnostic["code"], i: number): ScrDiagnostic => ({
    code,
    message: `site ${i}`,
    loc: { file: "a.ts", start: 0, end: 5 },
  });
  const few = Array.from({ length: 3 }, (_, i) => warning("SC6001", i));
  const fewText = renderWarnings(few, new Map([["a.ts", text]]));
  expect(fewText).not.toContain("not shown");
  expect(fewText).toContain("3 warnings: the program compiled");

  const many = [
    ...Array.from({ length: WARNINGS_RENDERED + 7 }, (_, i) => warning("SC6001", i)),
    warning("SC6002", 99),
  ];
  const manyText = renderWarnings(many, new Map([["a.ts", text]]));
  expect(manyText.match(/warning SC6001/g)?.length).toBe(WARNINGS_RENDERED);
  expect(manyText).toContain(
    "8 more warnings not shown (SC6001 ×7, SC6002 ×1); 'scriptc coverage --print=diagnostics' lists every site.",
  );
  expect(manyText).toContain(`${WARNINGS_RENDERED + 8} warnings: the program compiled`);
});

test("SC5005 renders as a warning with a warning caret", () => {
  const text = "let x = 1;";
  const d = ffiUnusedBindingDiag("foo", { file: "a.ts", start: 0, end: 3 });
  const out = renderDiagnostic(d, { text });
  expect(out.split("\n")[0]).toBe(
    "a.ts:1:1 - warning SC5005: FFI manifest binding 'foo' is not declared in this program, so it is not bound",
  );
  const colored = renderDiagnostic(d, { text }, { color: true });
  expect(colored).toContain("\x1b[33mwarning\x1b[0m");
  expect(colored).toContain("\x1b[33m^~~");
});

test("a diagnostic before the file start renders at the first column", () => {
  const ice: ScrDiagnostic = {
    code: "SC9001",
    message: "ice",
    loc: { file: "a.ts", start: -1, end: -1 },
  };
  const out = renderDiagnostic(ice, { text: "let x = 1;" });
  expect(out.split("\n")).toEqual([
    "a.ts:1:1 - error SC9001: ice",
    "",
    "  1 | let x = 1;",
    "    | ^",
  ]);
});

test("deferred warnings count columns over the file as written", () => {
  const text = "1111111111222222";
  const d: ScrDiagnostic = {
    code: "SC6015",
    message: "defers",
    loc: { file: "a.ts", start: 15, end: 16 },
    inserted: [[0, 10]],
  };
  expect(renderDeferredWarnings([d], new Map([["a.ts", text]]))).toContain("  a.ts:1:6: defers");
});

test("startup warnings count their diagnostics", () => {
  const text = "const x = 1;";
  const one: ScrDiagnostic = {
    code: "SC6201",
    message: "cannot start",
    loc: { file: "a.ts", start: 0, end: 1 },
  };
  const texts = new Map([["a.ts", text]]);
  expect(renderStartupWarnings([one], texts)).toContain("1 warning:");
  expect(renderStartupWarnings([one, one], texts)).toContain("2 warnings:");
});
