import { expect, test } from "vitest";
import type { ScrDiagnostic } from "../diagnostics/diagnostic.js";
import type { LowerStats } from "../frontend/lowering/lowerer.js";
import { renderCoverage, type CoverageInput } from "./report.js";

const emptyStats: LowerStats = { statementsTotal: 0, statementsFailed: 0, functionsSkipped: 0 };

function preflight(...diagnostics: ScrDiagnostic[]): CoverageInput {
  return { file: "main.ts", stats: emptyStats, diagnostics, preflightFailed: true };
}

function diag(code: ScrDiagnostic["code"], message: string): ScrDiagnostic {
  return { code, message, loc: { file: "main.ts", start: 0, end: 5 } };
}

test("a malformed JSON module is not reported as an unsupported import site", () => {
  const out = renderCoverage(
    preflight(diag("SC0003", "imported JSON module 'data.json' is not valid JSON")),
  );
  expect(out).not.toContain("unsupported import site");
  expect(out).toContain("analysis stopped at preflight: 1 malformed JSON module");
  expect(out).toContain("SC0003");
});

test("a checker panic is not reported as an unsupported import site", () => {
  const out = renderCoverage(preflight(diag("SC0004", "the TypeScript checker crashed")));
  expect(out).not.toContain("unsupported import site");
  expect(out).toContain("analysis stopped at preflight: 1 checker panic");
  expect(out).toContain("SC0004");
});

test("an ECMAScript early error is not reported as an unsupported import site", () => {
  // SC0005-SC0015 are the early errors the checker does not model.
  for (const code of ["SC0005", "SC0010", "SC0015"] as const) {
    const out = renderCoverage(preflight(diag(code, "the source has an early error")));
    expect(out).not.toContain("unsupported import site");
    expect(out).toContain("analysis stopped at preflight: 1 early syntax error");
    expect(out).toContain(code);
  }
});

test("an unfollowed tsconfig setting is not reported as an unsupported import site", () => {
  const out = renderCoverage(
    preflight(diag("SC0016", 'tsconfig "jsx": scriptc does not follow this setting')),
  );
  expect(out).not.toContain("unsupported import site");
  expect(out).toContain("analysis stopped at preflight: 1 incompatible tsconfig setting");
  expect(out).toContain("SC0016");
});

test("an internal compiler error is not reported as an unsupported import site", () => {
  const out = renderCoverage(
    preflight(diag("SC9001", "internal compiler error: broken invariant")),
  );
  expect(out).not.toContain("unsupported import site");
  expect(out).toContain("analysis stopped at preflight: 1 internal compiler error");
  expect(out).toContain("SC9001");
});

test("several preflight shapes are each named, and import fences keep their wording", () => {
  const out = renderCoverage(
    preflight(
      diag("SC0003", "malformed JSON"),
      diag("SC0005", "duplicate lexical declaration"),
      diag("SC9001", "internal compiler error"),
      diag("SC1010", "package imports outside the supported set"),
    ),
  );
  expect(out).toContain("1 malformed JSON module");
  expect(out).toContain("1 early syntax error");
  expect(out).toContain("1 internal compiler error");
  // The import fence keeps the module-graph wording, and counts only itself.
  expect(out).toContain("1 unsupported import site — the module graph must load");
});

test("every project configuration conflict is listed, not only the first", () => {
  const out = renderCoverage(
    preflight(
      diag("SC0002", 'tsconfig "strict" is not true'),
      diag("SC0002", 'tsconfig "target" must be at least ES2022'),
    ),
  );
  expect(out).toContain("not analyzable");
  expect(out).toContain('tsconfig "strict" is not true');
  expect(out).toContain('tsconfig "target" must be at least ES2022');
});

test("a configuration conflict still names the other preflight failures", () => {
  const out = renderCoverage(
    preflight(
      diag("SC0002", 'tsconfig "strict" is not true'),
      diag("SC0016", 'tsconfig "module": scriptc does not follow "commonjs"'),
      diag("SC1013", "import = require(...) assignments"),
      diag("SC1013", "import = require(...) assignments"),
    ),
  );
  expect(out).toContain("not analyzable");
  expect(out).toContain('tsconfig "strict" is not true');
  expect(out).toContain("1 incompatible tsconfig setting");
  expect(out).toContain("2 unsupported import sites");
  // The already-rendered configuration code is not repeated as an anonymous row.
  expect(out).not.toContain("blocking diagnostic");
});

test("an unknown scriptc setting still names the other preflight failures", () => {
  const out = renderCoverage(
    preflight(
      diag("SC8004", 'unknown scriptc setting "strict"'),
      diag("SC0016", 'tsconfig "module": scriptc does not follow "commonjs"'),
      diag("SC1013", "import = require(...) assignments"),
    ),
  );
  expect(out).toContain("the project's scriptc configuration has 1 unknown setting");
  expect(out).toContain("1 incompatible tsconfig setting");
  expect(out).toContain("1 unsupported import site");
  expect(out).not.toContain("blocking diagnostic");
});

test("TypeScript errors still name the other preflight failures", () => {
  const out = renderCoverage(
    preflight(
      diag("SC0001", "Type 'number' is not assignable to type 'string'"),
      diag("SC0016", 'tsconfig "module": scriptc does not follow "commonjs"'),
      diag("SC1013", "import = require(...) assignments"),
    ),
  );
  expect(out).toContain("1 TypeScript error");
  expect(out).toContain("1 incompatible tsconfig setting");
  expect(out).toContain("1 unsupported import site");
  expect(out).not.toContain("blocking diagnostic");
});
