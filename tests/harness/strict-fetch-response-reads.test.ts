/* Typed Response property reads stay in the static tier. `await fetch(...)`
 * answers a checked-dynamic handle, but every member the static Response
 * surface declares (status, ok, statusText, url, redirected, type, headers,
 * body, bodyUsed) reads at its declared static type through the native
 * handle's property read, so a typed program reports no SC6107 under
 * --strict. The computed single-literal spelling reads the same property.
 */
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixture = (name: string) => join(repoRoot, "tests/coverage-fixtures", name);

test("typed Response property reads take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-fetch-response-reads.ts"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("typed Response clone and Headers methods take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-fetch-response-clone-headers.ts"), {
    strict: true,
  });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("static RequestInit and HeadersInit literals take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-fetch-request-init.ts"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("typed Cipheriv/Decipheriv methods take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-crypto-cipher.ts"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("typed ECDH methods take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-crypto-ecdh.ts"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("cipher output-encoding result types take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-crypto-cipher-output.ts"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("cipher tag-direction errors take no SC6107 under --strict", () => {
  const { coverage } = analyze(fixture("strict-crypto-cipher-direction.js"), { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code)).not.toContain("SC6107");
  expect(coverage.stats.statementsDynamic).toBe(0);
});
