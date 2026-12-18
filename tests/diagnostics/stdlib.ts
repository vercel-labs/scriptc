// tsc-clean misuses of the standard-library surface: each line below is
// valid TypeScript against the ambient declarations but outside the
// supported lowering (most library, island-backed, string, and number
// functions have no value form; the checked-dynamic fs function values are
// the explicit exception; `process` itself is not a first-class value).
import { writeFile } from "node:fs/promises";
const exit = process.exit;
const p = process;
const env = process.env;
const flo = Math.floor; // fixed-arity Math functions have native value forms
const upper = "abc".toUpperCase;
const fix = (1.5).toFixed;
const pf = parseFloat;
// The promise writer with behavior-bearing options remains call-only: a
// native adapter would discard the mode argument and create files with
// default permissions instead of the requested restrictive ones. The
// synchronous writers, mkdir and open bind as checked-dynamic values that
// validate the same options at the call.
function takeAsyncWriter(writer: (path: string, data: string, options: { mode: number }) => Promise<void>): void {
  void writer("/tmp/scriptc-secure-async", "secret", { mode: 0o600 });
}
takeAsyncWriter(writeFile);
// Reached: every unsafe value use above must retain its compile-time fence.
