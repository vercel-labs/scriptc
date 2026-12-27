/* A refusal must blame the overlay annotations it depends on, not the files
 * it merely touches. Blaming the refused file itself would make
 * excludeRefusedOverlay (index.ts) drop the whole file to dynamic `any`
 * instead of the annotations inside the enclosing function. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { ScrDiagnostic } from "../../diagnostics/diagnostic.js";
import type * as ts from "../ts7/adapter.js";
import { Ts7Host } from "../ts7/program-host.js";
import { Ts7Api } from "../ts7/rpc-api.js";
import { attributeOverlayRefusals } from "./fallback.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Load `files` as one program; `run` gets the program and each file's path. */
function withProgram(
  files: Readonly<Record<string, string>>,
  run: (program: ts.Program, paths: Readonly<Record<string, string>>) => void,
): void {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-shape-fallback-"));
  directories.push(directory);
  const host = new Ts7Host((options) => new Ts7Api(options), { cwd: directory });
  const paths: Record<string, string> = {};
  for (const [name, text] of Object.entries(files)) {
    const path = join(directory, name);
    writeFileSync(path, text);
    host.addVirtualFile(path, text);
    paths[name] = path;
  }
  const program = host.createProgram(Object.values(paths), { noLib: true, types: [] });
  try {
    run(program, paths);
  } finally {
    program.dispose();
    host.close();
  }
}

/** A refusal at `needle`, one character wide. */
function refusal(file: string, text: string, needle: string): ScrDiagnostic {
  const start = text.indexOf(needle);
  if (start < 0) throw new Error(`fixture has no ${needle}`);
  return { code: "SC1010", message: "refused", loc: { file, start, end: start + 1 } };
}

const enclosingFunctionSource = `export function refusedFn() {
  /** @type {number} @scriptcShape #1 */
  const helper = 1;
  const refused = unresolved();
  return helper;
}

export function healthyFn() {
  /** @type {number} @scriptcShape #2 */
  const other = 2;
  return other;
}
`;

test("a refusal blames the annotations inside its enclosing function, not the file", () => {
  withProgram({ "main.ts": enclosingFunctionSource }, (program, paths) => {
    const file = paths["main.ts"]!;
    const blame = attributeOverlayRefusals(
      program,
      [refusal(file, enclosingFunctionSource, "unresolved()")],
      new Set([file]),
      true,
    );
    // Annotation 1 is inside the refused function; annotation 2 is not.
    expect(blame.annotations.get(file)).toEqual(new Set([1]));
    expect(blame.files).toEqual(new Set([file]));
    expect(blame.unattributed).toBe(0);
  });
});

// `plain` is a global (both files are scripts), so the refusal names a
// declaration in another overlay file that carries no annotation. The
// prologue keeps the marked declaration out of the source file's leading
// trivia, which the enclosing-node walk reads too.
const crossFileSource = `"use strict";
/** @type {number} @scriptcShape #3 */
const declared = 1;
function fn() {
  const used = plain() + declared;
  return used;
}
`;
const crossFileOther = `function plain() {
  return 1;
}
`;

test("a named declaration without an annotation does not stop statement attribution", () => {
  withProgram({ "main.ts": crossFileSource, "other.ts": crossFileOther }, (program, paths) => {
    const file = paths["main.ts"]!;
    const other = paths["other.ts"]!;
    const blame = attributeOverlayRefusals(
      program,
      [refusal(file, crossFileSource, "plain()")],
      new Set([file, other]),
      true,
    );
    // The refused expression only names `plain`; the statement it sits in
    // also names the annotated `declared`.
    expect(blame.annotations.get(file)).toEqual(new Set([3]));
    expect(blame.files).toEqual(new Set([file, other]));
    expect(blame.unattributed).toBe(0);
  });
});

// Both refusals sit in one function marked 1, so the enclosing-node walk
// blames 1 for each of them. The second refusal names `plain`, which carries
// no annotation: it has evidence of its own even though the first refusal
// already recorded 1, so it must not fall through to the enclosing-function
// fallback, which would also blame the unrelated annotation 2.
const batchedSource = `"use strict";
/** @type {number} @scriptcShape #1 */
function refusedFn() {
  const first = unresolved();
  const second = plain();
  /** @type {number} @scriptcShape #2 */
  const unrelated = 2;
  return first + second + unrelated;
}
`;
const batchedOther = `function plain() {
  return 1;
}
`;

test("a second refusal in the same marked function keeps its own attribution", () => {
  withProgram({ "main.ts": batchedSource, "other.ts": batchedOther }, (program, paths) => {
    const file = paths["main.ts"]!;
    const other = paths["other.ts"]!;
    const blame = attributeOverlayRefusals(
      program,
      [refusal(file, batchedSource, "unresolved()"), refusal(file, batchedSource, "plain()")],
      new Set([file, other]),
      true,
    );
    expect(blame.annotations.get(file)).toEqual(new Set([1]));
    expect(blame.files).toEqual(new Set([file, other]));
    expect(blame.unattributed).toBe(0);
  });
});

// `shared` carries annotation 3 and a refusal in each of two functions names
// it. The second refusal must still find it: a declaration the first refusal
// walked is evidence for this one too, so it must not fall back to its
// enclosing function and blame that function's unrelated annotation 4.
const revisitedSource = `"use strict";
function first() {
  const value = shared();
  return value;
}
function second() {
  /** @type {number} @scriptcShape #4 */
  const local = 2;
  const value = shared() + local;
  return value;
}
`;
const revisitedOther = `/** @type {number} @scriptcShape #3 */
function shared() {
  return 1;
}
`;

test("a refusal in a second function still blames a declaration an earlier refusal walked", () => {
  withProgram({ "main.ts": revisitedSource, "other.ts": revisitedOther }, (program, paths) => {
    const file = paths["main.ts"]!;
    const other = paths["other.ts"]!;
    const blame = attributeOverlayRefusals(
      program,
      [
        refusal(file, revisitedSource, "shared();"),
        refusal(file, revisitedSource, "shared() + local"),
      ],
      new Set([file, other]),
      true,
    );
    expect(blame.annotations.get(other)).toEqual(new Set([3]));
    // A main.ts entry would be annotation 4, blamed by the fallback.
    expect(blame.annotations.has(file)).toBe(false);
    expect(blame.unattributed).toBe(0);
  });
});
