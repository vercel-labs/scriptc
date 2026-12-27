import { expect, test } from "vitest";
import { RUNTIME_ABI_MARKER, RUNTIME_ABI_VERSION } from "../backend/runtime-abi.js";
import {
  IR_ABI_COMPAT_TABLE,
  checkIrAbiCompat,
  type IrAbiCheckResult,
  type IrAbiCompatFailure,
  type IrAbiCompatRange,
  type IrAbiHeader,
} from "./abi-compat.js";
import { IR_CAPABILITIES } from "./external-format.js";
import { IR_VERSION } from "./serialize.js";

const header = (overrides: Partial<IrAbiHeader> = {}): IrAbiHeader => ({
  irVersion: 17,
  runtimeAbi: { min: 54, max: 55 },
  capabilities: ["core-static"],
  ...overrides,
});

function expectOk(result: IrAbiCheckResult): Extract<IrAbiCheckResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected compatibility, got ${JSON.stringify(result.failures)}`);
  return result;
}

function expectFailures(result: IrAbiCheckResult): readonly IrAbiCompatFailure[] {
  if (result.ok) throw new Error("expected a compatibility failure");
  return result.failures;
}

test("the table covers the IR version and runtime ABI this compiler emits", () => {
  const row = IR_ABI_COMPAT_TABLE.find((candidate) => candidate.irVersion === IR_VERSION);
  if (row === undefined) throw new Error("IR_ABI_COMPAT_TABLE has no row for IR_VERSION");
  expect(RUNTIME_ABI_MARKER).toBe(`scr_runtime_abi_v${RUNTIME_ABI_VERSION}`);
  expect(row.minAbi).toBeLessThanOrEqual(RUNTIME_ABI_VERSION);
  expect(RUNTIME_ABI_VERSION).toBeLessThanOrEqual(row.maxAbi);
  expect(IR_VERSION).toBe(17);
  expect(RUNTIME_ABI_VERSION).toBe(55);
  expect(row.minAbi).toBe(54);
  expect(row.maxAbi).toBe(55);
});

test("the table is ordered, names only known capabilities, and keeps floors inside each row", () => {
  const versions = IR_ABI_COMPAT_TABLE.map((row) => row.irVersion);
  expect(versions).toEqual([...versions].sort((left, right) => left - right));
  expect(new Set(versions).size).toBe(versions.length);
  for (const row of IR_ABI_COMPAT_TABLE) {
    expect(Number.isSafeInteger(row.irVersion), String(row.irVersion)).toBe(true);
    expect(Number.isSafeInteger(row.minAbi), String(row.minAbi)).toBe(true);
    expect(Number.isSafeInteger(row.maxAbi), String(row.maxAbi)).toBe(true);
    expect(row.minAbi, `IR version ${row.irVersion}`).toBeLessThanOrEqual(row.maxAbi);
    for (const [capability, floor] of Object.entries(row.capabilityMinAbi)) {
      expect(IR_CAPABILITIES, capability).toContain(capability);
      expect(Number.isSafeInteger(floor), capability).toBe(true);
      expect(floor, capability).toBeGreaterThanOrEqual(row.minAbi);
      expect(floor, capability).toBeLessThanOrEqual(row.maxAbi);
    }
  }
});

test("a header for the current IR version and compiler ABI is compatible", () => {
  const result = expectOk(checkIrAbiCompat({ header: header() }));
  expect(result.irVersion).toBe(17);
  expect(result.minAbi).toBe(54);
  expect(result.maxAbi).toBe(55);
});

test("an omitted maximum defaults to the minimum", () => {
  // An omitted maximum is the minimum, so this header declares 55..55: inside
  // the row's 54..55 and around the compiler's own 55.
  const exact = expectOk(checkIrAbiCompat({ header: header({ runtimeAbi: { min: 55 } }) }));
  expect(exact.minAbi).toBe(54);
  expect(exact.maxAbi).toBe(55);
  const failures = expectFailures(
    checkIrAbiCompat({ header: header({ runtimeAbi: { min: 53 } }) }),
  );
  expect(failures.map((failure) => failure.code)).toEqual(["SC3013", "SC3013"]);
});

test("a malformed ABI range or IR version is a schema failure", () => {
  for (const runtimeAbi of [
    { min: 0 },
    { min: -1 },
    { min: 1.5 },
    { min: Number.NaN },
    { min: 54, max: 53 },
    { min: 54, max: 0 },
  ]) {
    const failures = expectFailures(checkIrAbiCompat({ header: header({ runtimeAbi }) }));
    expect(
      failures.map((failure) => failure.code),
      JSON.stringify(runtimeAbi),
    ).toEqual(["SC3010"]);
  }
  for (const irVersion of [0, -1, 1.5, Number.NaN]) {
    const failures = expectFailures(checkIrAbiCompat({ header: header({ irVersion }) }));
    expect(
      failures.map((failure) => failure.code),
      String(irVersion),
    ).toEqual(["SC3010"]);
  }
});

test("a capabilities value that is not an array is a schema failure", () => {
  const capabilities = null as unknown as readonly string[];
  const failures = expectFailures(checkIrAbiCompat({ header: header({ capabilities }) }));
  expect(failures.map((failure) => failure.code)).toEqual(["SC3010"]);
});

test("an unsupported IR version or capability is rejected before the ABI check", () => {
  const newer = expectFailures(checkIrAbiCompat({ header: header({ irVersion: 18 }) }));
  expect(newer.map((failure) => failure.code)).toEqual(["SC3011"]);
  expect(newer[0]?.message).toContain("supported: 17");

  const unknown = expectFailures(
    checkIrAbiCompat({ header: header({ capabilities: ["core-static", "telepathy"] }) }),
  );
  expect(unknown.map((failure) => failure.code)).toEqual(["SC3011"]);
  expect(unknown[0]?.message).toContain('"telepathy"');
});

test("a declared range that misses the table's range is an ABI mismatch", () => {
  for (const runtimeAbi of [{ min: 56 }, { min: 50, max: 53 }]) {
    const failures = expectFailures(checkIrAbiCompat({ header: header({ runtimeAbi }) }));
    expect(
      failures.map((failure) => failure.code),
      JSON.stringify(runtimeAbi),
    ).toEqual(["SC3013", "SC3013"]);
    expect(failures[0]?.message).toContain("does not intersect the supported range 54..55");
  }
});

test("a declared range that excludes this compiler's ABI is an ABI mismatch", () => {
  const failures = expectFailures(
    checkIrAbiCompat({
      header: header({ runtimeAbi: { min: 54, max: 54 } }),
      compilerAbi: { version: 55, marker: "scr_runtime_abi_v55" },
    }),
  );
  expect(failures.map((failure) => failure.code)).toEqual(["SC3013"]);
  expect(failures[0]?.message).toContain("55 (scr_runtime_abi_v55)");
});

test("a capability floor raises the minimum ABI for the capabilities a header declares", () => {
  const table: readonly IrAbiCompatRange[] = [
    { irVersion: 17, minAbi: 54, maxAbi: 56, capabilityMinAbi: { workers: 55 } },
  ];
  const withWorkers = header({
    runtimeAbi: { min: 54, max: 56 },
    capabilities: ["core-static", "workers"],
  });
  const oldCompiler = expectFailures(
    checkIrAbiCompat({
      header: withWorkers,
      table,
      compilerAbi: { version: 54, marker: "scr_runtime_abi_v54" },
    }),
  );
  expect(oldCompiler.map((failure) => failure.code)).toEqual(["SC3013"]);
  expect(oldCompiler[0]?.message).toContain("capability floors: workers 55");

  const compatible = expectOk(
    checkIrAbiCompat({
      header: withWorkers,
      table,
      compilerAbi: { version: 55, marker: "scr_runtime_abi_v55" },
    }),
  );
  expect(compatible.minAbi).toBe(55);
  expect(compatible.maxAbi).toBe(56);
});

test("a runtime pack must match the compiler ABI and lie inside the declared range", () => {
  const runtimePack = {
    runtime_abi: { version: RUNTIME_ABI_VERSION, marker: RUNTIME_ABI_MARKER },
    path: "/packs/linux-x64-gnu/runtime-pack.json",
  };
  expectOk(checkIrAbiCompat({ header: header(), runtimePack }));

  const olderPack = expectFailures(
    checkIrAbiCompat({
      header: header(),
      runtimePack: { ...runtimePack, runtime_abi: { ...runtimePack.runtime_abi, version: 53 } },
    }),
  );
  expect(olderPack.map((failure) => failure.code)).toEqual(["SC3003"]);
  expect(olderPack[0]?.message).toContain("runtime pack /packs/linux-x64-gnu/runtime-pack.json");

  const otherMarker = expectFailures(
    checkIrAbiCompat({
      header: header(),
      runtimePack: {
        ...runtimePack,
        runtime_abi: { ...runtimePack.runtime_abi, marker: "scr_runtime_abi_v53" },
      },
    }),
  );
  expect(otherMarker.map((failure) => failure.code)).toEqual(["SC3003"]);
});

test("the check reads only its input", () => {
  const table = [...IR_ABI_COMPAT_TABLE];
  const input = header({ capabilities: ["core-static", "workers"] });
  checkIrAbiCompat({
    header: input,
    runtimePack: { runtime_abi: { version: RUNTIME_ABI_VERSION, marker: RUNTIME_ABI_MARKER } },
  });
  expect(IR_ABI_COMPAT_TABLE).toEqual(table);
  expect(input).toEqual({
    irVersion: 17,
    runtimeAbi: { min: 54, max: 55 },
    capabilities: ["core-static", "workers"],
  });
});
