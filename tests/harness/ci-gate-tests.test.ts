import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { corpusModuleIndex } from "../../scripts/ci-fast-tests.mjs";
import { GATE_SAMPLE_SIZE, stratifiedSample } from "../../scripts/ci/gate-sample.mjs";
import { changedPrograms, gateCorpus } from "../../scripts/ci/gate-tests.mjs";

const costs = (program: string) => Number.parseInt(program.split("-")[1]!, 10);

test("the sample is deterministic and honours its size", () => {
  const programs = Array.from({ length: 800 }, (_, index) => `program-${index}`);
  const first = stratifiedSample(programs, costs, 80);
  const second = stratifiedSample([...programs].reverse(), costs, 80);
  expect(second).toEqual(first);
  expect(first).toHaveLength(80);
  expect(new Set(first).size).toBe(80);
  // A size larger than the corpus takes every program once.
  expect(stratifiedSample(programs, costs, 1000).sort()).toEqual([...programs].sort());
});

test("every cost stratum contributes, so the slow programs are represented", () => {
  // Cost rises with the index, so each stratum is a contiguous band of the sorted list: a sample that draws from
  // every band must reach both ends of the range.
  const programs = Array.from({ length: 800 }, (_, index) => `program-${index}`);
  const sample = stratifiedSample(programs, costs, 80).map(costs);
  expect(Math.min(...sample)).toBeLessThan(10);
  expect(Math.max(...sample)).toBeGreaterThanOrEqual(790);
  // Eight strata, ten programs each: no band is missing.
  for (let stratum = 0; stratum < 8; stratum += 1) {
    const start = stratum * 100;
    const end = start + 99;
    expect(
      sample.some((cost) => cost >= start && cost <= end),
      `stratum ${stratum}`,
    ).toBe(true);
  }
});

test("the diff's modules reach the programs that exercise them", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-corpus-"));
  try {
    mkdirSync(join(dir, "http-program"), { recursive: true });
    writeFileSync(join(dir, "http-program", "main.ts"), 'import http from "node:http";\n');
    writeFileSync(join(dir, "http-program", "helper.ts"), 'import https from "node:https";\n');
    writeFileSync(join(dir, "fs-program.ts"), 'import fs from "node:fs";\n');
    writeFileSync(
      join(dir, "both.ts"),
      'import fs from "node:fs";\nimport http from "node:http";\n',
    );
    const index = corpusModuleIndex(dir);
    expect([...changedPrograms(["packages/runtime/src/scr_http.c"], index)].sort()).toEqual([
      "both.ts",
      "http-program/main.ts",
    ]);
    // A nested module of the directory program is not an entry: the program's imports are its main file's.
    expect([...changedPrograms(["packages/runtime/src/scr_fs.c"], index)].sort()).toEqual([
      "both.ts",
      "fs-program.ts",
    ]);
    // A file naming no Node module reaches nothing.
    expect([...changedPrograms(["packages/compiler/src/backend/llvm/lower.ts"], index)]).toEqual(
      [],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the gate's corpus is the sample plus what the diff reaches, sorted and unique", () => {
  const plain = gateCorpus({ changed: [], size: 40 });
  expect(plain).toHaveLength(40);
  expect(plain).toEqual([...plain].sort());
  const withHttp = gateCorpus({ changed: ["packages/runtime/src/scr_http.c"], size: 40 });
  expect(withHttp.length).toBeGreaterThan(plain.length);
  expect(new Set(withHttp).size).toBe(withHttp.length);
  expect(withHttp).toEqual([...plain, ...withHttp.filter((p) => !plain.includes(p))].sort());
  // The default size is the gate's published sample.
  expect(GATE_SAMPLE_SIZE).toBe(600);
});
