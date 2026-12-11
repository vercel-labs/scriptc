import { describe, expect, test } from "vitest";
import {
  dynamicTierDiag,
  renderPerformanceWarnings,
  strictDynamicTierDiag,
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

  test("a loop-hot function whose construct is not a loop says it runs in a loop", () => {
    const value = diag([
      {
        name: "read",
        where: "app.ts:5",
        loc,
        hot: "loop",
        cause: { kind: "any", name: "obj" },
        construct: { kind: "property", type: "any" },
      },
      {
        name: "invoke",
        where: "app.ts:7",
        loc,
        hot: "loop",
        cause: { kind: "any", name: "fn" },
        construct: { kind: "call", type: "any" },
      },
    ]);
    expect(value.message.split("\n")).toEqual([
      "2 functions that likely run often use untyped values, which runs slower than typed code:",
      "  read (app.ts:5): a property read on `any`, because `obj` is `any`, in a loop",
      "  invoke (app.ts:7): a call of `any`, because `fn` is `any`, in a loop",
    ]);
  });

  test("a loop construct does not repeat the hot reason", () => {
    for (const construct of [
      { kind: "for-of", type: "any" },
      { kind: "for", type: "any" },
      { kind: "while", type: "any" },
    ] as const) {
      const value = diag([
        {
          name: "scan",
          where: "app.ts:8",
          loc,
          hot: "loop",
          cause: { kind: "any", name: "xs" },
          construct,
        },
      ]);
      expect(value.message).not.toContain("in a loop");
    }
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

describe("SC6107 names the crossing that makes a class dynamic", () => {
  test("an instance handed to an `any` parameter names the parameter and site", () => {
    const value = strictDynamicTierDiag(
      [
        {
          name: "class.branchPropertiesOrEmpty:Box",
          where: "app.ts:14",
          loc,
          hot: null,
          cause: {
            kind: "class-crossing",
            name: "Box",
            className: "Box",
            where: "app.ts:17",
            parameter: { name: "value", type: "any" },
          },
        },
      ],
      [],
      loc,
    );
    expect(value?.message).toContain(
      "class.branchPropertiesOrEmpty:Box (app.ts:14): an instance of `Box` flows into an `any` parameter `value` at app.ts:17",
    );
  });

  test("an interface-typed parameter keeps its spelling and name", () => {
    const value = strictDynamicTierDiag(
      [
        {
          name: "use",
          where: "app.ts:6",
          loc,
          hot: null,
          cause: {
            kind: "class-crossing",
            name: "Log",
            className: "Log",
            where: "app.ts:8",
            parameter: { name: "sink", type: "Sink" },
          },
        },
      ],
      [],
      loc,
    );
    expect(value?.message).toContain(
      "an instance of `Log` flows into a `Sink` parameter `sink` at app.ts:8",
    );
  });

  test("a crossing with no call parameter says untyped code", () => {
    const value = strictDynamicTierDiag(
      [
        {
          name: "main",
          where: "app.ts:2",
          loc,
          hot: null,
          cause: { kind: "class-crossing", name: "Box", className: "Box", where: "app.ts:4" },
        },
      ],
      [],
      loc,
    );
    expect(value?.message).toContain("an instance of `Box` flows into untyped code at app.ts:4");
  });
});

test("a callback crossing says the callback receives the class", () => {
  const value = strictDynamicTierDiag(
    [
      {
        name: "class.branchPropertiesOrEmpty:Box",
        where: "app.ts:7",
        loc,
        hot: null,
        cause: {
          kind: "class-crossing",
          name: "Box",
          className: "Box",
          where: "app.ts:9",
          callback: true,
        },
      },
    ],
    [],
    loc,
  );
  expect(value?.message).toContain(
    "an untyped callback receiving `Box` values is checked at app.ts:9",
  );
});
