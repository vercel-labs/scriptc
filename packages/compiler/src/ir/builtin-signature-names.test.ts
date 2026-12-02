/* The builtin name a lib call carries is an opaque string, not the signature
 * table's key union: that union (3,077 names at the time of writing) sits
 * inside every IrExpr comparison, and one more builtin exhausts the checker's
 * comparison budget — unrelated files then fail with "Excessive complexity
 * comparing types". The closed set is applied where the name is used:
 * libFnSignature() answers the table's row for a builtin and undefined for a
 * name it does not hold, which the IR validator reports. */
import { expect, test } from "vitest";
import { libFnSignature, libFnSignatures } from "./builtin-signatures.js";

test("libFnSignature answers the table's row for a builtin", () => {
  const table = libFnSignatures();
  expect(libFnSignature("http.reqDestroyError")).toBe(table["http.reqDestroyError"]);
  expect(libFnSignature("http.resDestroyError")).toBe(table["http.resDestroyError"]);
});

test("libFnSignature answers undefined for a name the table does not hold", () => {
  expect(libFnSignature("http.notABuiltin")).toBeUndefined();
  expect(libFnSignature("")).toBeUndefined();
});
