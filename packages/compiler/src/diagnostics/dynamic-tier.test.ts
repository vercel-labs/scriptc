import { describe, expect, test } from "vitest";
import {
  dynamicTierDiag,
  renderPerformanceWarnings,
  type DynamicTierEntry,
} from "./dynamic-tier.js";
import type { SrcLoc } from "../ir/ir.js";

const loc: SrcLoc = { file: "src/app.ts", start: 0, end: 1 };

function diag(entries: DynamicTierEntry[]) {
  const value = dynamicTierDiag(entries, [], loc);
  if (value === null) throw new Error("expected a SC6101 diagnostic");
  return value;
}

describe("SC6101 names the function, its location and the untyped construct", () => {
  test("a for-of loop over an untyped JSON.parse result", () => {
    const value = diag([
      {
        name: "total",
        where: "app.ts:4",
        loc,
        hot: "loop",
        cause: { kind: "json-binding", name: "items" },
        construct: { kind: "for-of", type: "unknown[]" },
      },
    ]);
    expect(value.message.split("\n")).toEqual([
      "1 function that likely runs often uses untyped values, which runs slower than typed code:",
      "  total (app.ts:4): a for…of loop over `unknown[]`, because `items` holds an untyped `JSON.parse` result",
    ]);
  });

  test("a called-in-loop function keeps its hot reason after the construct", () => {
    const value = diag([
      {
        name: "emit",
        where: "app.ts:9",
        loc,
        hot: "called-in-loop",
        cause: { kind: "any", name: "payload" },
        construct: { kind: "call", type: "any" },
      },
    ]);
    expect(value.message).toContain(
      "emit (app.ts:9): a call of `any`, because `payload` is `any`, called in a loop",
    );
  });

  test("an untyped JavaScript file reads as a sentence", () => {
    const value = diag([
      {
        name: "centroid",
        where: "app.js:7",
        loc,
        hot: "loop",
        cause: { kind: "javascript" },
        construct: { kind: "for-of", type: "any" },
      },
    ]);
    expect(value.message).toContain(
      "centroid (app.js:7): a for…of loop over `any`, because the file is untyped JavaScript",
    );
  });

  test("the build warning prints every named function, not just the count", () => {
    const value = diag([
      {
        name: "total",
        where: "app.ts:4",
        loc,
        hot: "loop",
        cause: { kind: "json-binding", name: "items" },
        construct: { kind: "for-of", type: "unknown[]" },
      },
      {
        name: "emit",
        where: "app.ts:9",
        loc,
        hot: "recursive",
        cause: { kind: "any", name: "payload" },
      },
    ]);
    const text = renderPerformanceWarnings([value]);
    expect(text).toContain("warning SC6101: 2 functions that likely run often use untyped values");
    expect(text).toContain("  total (app.ts:4): a for…of loop over `unknown[]`");
    expect(text).toContain("  emit (app.ts:9): `payload` is `any`, recursive");
    expect(text).toContain("The program compiled.");
  });
});
